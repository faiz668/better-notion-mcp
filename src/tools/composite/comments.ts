/**
 * Comments Composite Tool
 * Manage page comments: list, get, create
 */

import type { Client } from '@notionhq/client'
import { NotionMCPError, retryWithBackoff, throwUnknownAction, withErrorHandling } from '../helpers/errors.js'
import { autoPaginate, ConcurrencyQueue } from '../helpers/pagination.js'
import * as RichText from '../helpers/richtext.js'

/** Block types representing separate pages/databases that should not be crawled for this page's comments */
const SKIP_COMMENT_BLOCK_TYPES = new Set(['child_page', 'child_database'])

/** Max recursion depth when traversing nested body blocks for inline comments */
const MAX_COMMENT_BLOCK_DEPTH = 5

/** Max concurrent Notion API requests when traversing blocks and listing block comments */
const COMMENT_TRAVERSAL_CONCURRENCY = 5

function isInaccessibleBlockError(error: any): boolean {
  return error?.code === 'object_not_found' || error?.code === 'restricted_resource'
}

/**
 * Recursively collect body block IDs for a page in document pre-order.
 * Skips child_page/child_database containers so sub-page comments are not pulled in.
 * Maps to: GET /v1/blocks/{id}/children
 */
async function collectBodyBlockIds(notion: Client, rootId: string): Promise<string[]> {
  const queue = new ConcurrencyQueue(COMMENT_TRAVERSAL_CONCURRENCY)
  const visited = new Set<string>([rootId])

  const collectFrom = async (parentId: string, depth: number): Promise<string[]> => {
    let children: any[]
    try {
      children = await queue.run(() =>
        autoPaginate((cursor) =>
          notion.blocks.children.list({
            block_id: parentId,
            start_cursor: cursor,
            page_size: 100
          })
        )
      )
    } catch (error) {
      if (depth > 0 && isInaccessibleBlockError(error)) {
        return []
      }
      throw error
    }

    const validChildren: any[] = []
    for (const block of children) {
      if (!block?.id || SKIP_COMMENT_BLOCK_TYPES.has(block.type) || visited.has(block.id)) {
        continue
      }
      visited.add(block.id)
      validChildren.push(block)
    }

    const nestedIds = await Promise.all(
      validChildren.map(async (block) => {
        const subIds =
          block.has_children && depth + 1 < MAX_COMMENT_BLOCK_DEPTH ? await collectFrom(block.id, depth + 1) : []
        return [block.id as string, ...subIds]
      })
    )

    return nestedIds.flat()
  }

  return collectFrom(rootId, 0)
}

/**
 * Fetch comments for each body block ID with bounded concurrency, preserving input order.
 * Skips individual blocks that are inaccessible or deleted.
 * Maps to: GET /v1/comments
 */
async function listCommentsForBlocks(notion: Client, blockIds: string[]): Promise<any[][]> {
  if (blockIds.length === 0) return []
  const queue = new ConcurrencyQueue(COMMENT_TRAVERSAL_CONCURRENCY)

  return Promise.all(
    blockIds.map((blockId) =>
      queue.run(async () => {
        try {
          return await autoPaginate((cursor) =>
            notion.comments.list({
              block_id: blockId,
              start_cursor: cursor
            })
          )
        } catch (error) {
          if (isInaccessibleBlockError(error)) {
            return []
          }
          throw error
        }
      })
    )
  )
}

export interface CommentsManageInput {
  page_id?: string
  comment_id?: string
  discussion_id?: string
  action: 'list' | 'get' | 'create' | 'update' | 'delete'
  content?: string // For create and update actions
}

/**
 * Manage comments (list, get, create, update, delete)
 * Maps to: GET /v1/comments, GET /v1/comments/{id}, POST /v1/comments, PATCH /v1/comments/{id}, DELETE /v1/comments/{id}
 */
export async function commentsManage(notion: Client, input: CommentsManageInput): Promise<any> {
  return withErrorHandling(
    async () => {
      switch (input.action) {
        case 'list': {
          if (!input.page_id) {
            throw new NotionMCPError('page_id required for list action', 'VALIDATION_ERROR', 'Provide page_id')
          }
          const pageId: string = input.page_id

          const pageComments = await autoPaginate(async (cursor) => {
            return await notion.comments.list({
              block_id: pageId,
              start_cursor: cursor
            })
          })

          // Inline comments are anchored on body blocks rather than the page itself
          const bodyBlockIds = await collectBodyBlockIds(notion, pageId)
          const blockCommentLists = await listCommentsForBlocks(notion, bodyBlockIds)

          const seenIds = new Set<string>()
          const comments: any[] = []
          for (const comment of [...pageComments, ...blockCommentLists.flat()]) {
            if (comment.id && seenIds.has(comment.id)) continue
            if (comment.id) seenIds.add(comment.id)
            comments.push(comment)
          }

          return {
            page_id: input.page_id,
            total_comments: comments.length,
            results: comments.map((comment: any) => ({
              id: comment.id,
              created_time: comment.created_time,
              created_by: comment.created_by,
              discussion_id: comment.discussion_id,
              text: RichText.extractPlainText(comment.rich_text),
              ...(comment.display_name ? { display_name: comment.display_name } : {}),
              parent: comment.parent
            }))
          }
        }
        case 'get': {
          if (!input.comment_id) {
            throw new NotionMCPError('comment_id required for get action', 'VALIDATION_ERROR', 'Provide comment_id')
          }

          const comment: any = await notion.comments.retrieve({
            comment_id: input.comment_id
          })

          const text = RichText.extractPlainText(comment.rich_text)

          return {
            action: 'get',
            comment_id: comment.id,
            created_time: comment.created_time,
            created_by: comment.created_by,
            discussion_id: comment.discussion_id,
            text,
            ...(comment.rich_text ? { rich_text: comment.rich_text } : {}),
            ...(comment.display_name ? { display_name: comment.display_name } : {}),
            parent: comment.parent,
            ...(!comment.rich_text && {
              _note:
                'rich_text unavailable in Notion API version 2025-09-03 for comments.retrieve. Comment content was set during creation.'
            })
          }
        }

        case 'create': {
          if (!input.content) {
            throw new NotionMCPError(
              'content required for create action',
              'VALIDATION_ERROR',
              'Provide comment content'
            )
          }

          // Either page_id or discussion_id must be provided
          if (!input.page_id && !input.discussion_id) {
            throw new NotionMCPError(
              'Either page_id or discussion_id is required for create action',
              'VALIDATION_ERROR',
              'Use page_id for new discussion, discussion_id for replies'
            )
          }

          const createParams: any = {
            rich_text: [RichText.text(input.content)]
          }

          // Add parent or discussion_id based on input
          if (input.discussion_id) {
            createParams.discussion_id = input.discussion_id
          } else {
            createParams.parent = {
              page_id: input.page_id
            }
          }

          // Wrap create so the outer withErrorHandling can apply the HTTP-status-based
          // OAuth 404 disambiguation to 404s raised by Notion (any code).
          const comment = await retryWithBackoff(() => notion.comments.create(createParams), {
            maxRetries: 3,
            context: { tool: 'comments' }
          })

          return {
            action: 'create',
            comment_id: comment.id,
            // Notion API returns `discussion_id` but the SDK response type omits it.
            // Cast to access the real runtime value; safe because the API contract
            // is documented at https://developers.notion.com/reference/create-a-comment.
            discussion_id: (comment as { discussion_id: string }).discussion_id,
            created: true
          }
        }
        case 'update': {
          if (!input.comment_id) {
            throw new NotionMCPError('comment_id required for update action', 'VALIDATION_ERROR', 'Provide comment_id')
          }
          if (!input.content) {
            throw new NotionMCPError(
              'content required for update action',
              'VALIDATION_ERROR',
              'Provide comment content'
            )
          }

          const comment: any = await notion.comments.update({
            comment_id: input.comment_id,
            rich_text: [RichText.text(input.content)] as any
          })

          return {
            action: 'update',
            comment_id: comment.id,
            text: RichText.extractPlainText(comment.rich_text),
            updated: true
          }
        }

        case 'delete': {
          if (!input.comment_id) {
            throw new NotionMCPError('comment_id required for delete action', 'VALIDATION_ERROR', 'Provide comment_id')
          }

          await notion.comments.delete({
            comment_id: input.comment_id
          })

          return {
            action: 'delete',
            comment_id: input.comment_id,
            deleted: true
          }
        }

        default:
          throwUnknownAction(input.action, ['list', 'get', 'create', 'update', 'delete'], 'comments')
      }
    },
    { tool: 'comments' }
  )()
}
