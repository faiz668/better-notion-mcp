/**
 * Comments Composite Tool Tests
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commentsManage } from './comments'

// Mock Notion Client
const mockNotion = {
  comments: {
    list: vi.fn(),
    retrieve: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn()
  },
  blocks: {
    retrieve: vi.fn(),
    children: {
      list: vi.fn()
    }
  }
}

describe('commentsManage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockNotion.blocks.children.list.mockResolvedValue({
      results: [],
      next_cursor: null,
      has_more: false
    })
  })

  describe('list', () => {
    it('should list comments for a page', async () => {
      mockNotion.comments.list.mockResolvedValue({
        results: [
          {
            id: 'comment-1',
            created_time: '2024-01-01',
            created_by: { id: 'user-1' },
            discussion_id: 'disc-1',
            rich_text: [{ type: 'text', text: { content: 'Test comment' } }],
            parent: { type: 'page_id', page_id: 'page-1' }
          },
          {
            id: 'comment-2',
            created_time: '2024-01-02',
            created_by: { id: 'user-2' },
            discussion_id: 'disc-1',
            rich_text: [{ type: 'text', text: { content: 'Another comment' } }],
            parent: { type: 'page_id', page_id: 'page-1' }
          }
        ],
        next_cursor: null,
        has_more: false
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.page_id).toBe('page-1')
      expect(result.total_comments).toBe(2)
      expect(result.results[0]).toEqual({
        id: 'comment-1',
        created_time: '2024-01-01',
        created_by: { id: 'user-1' },
        discussion_id: 'disc-1',
        text: 'Test comment',
        parent: { type: 'page_id', page_id: 'page-1' }
      })
      expect(mockNotion.comments.list).toHaveBeenCalledWith({
        block_id: 'page-1',
        start_cursor: undefined
      })
    })

    it('should return empty results when no comments', async () => {
      mockNotion.comments.list.mockResolvedValue({
        results: [],
        next_cursor: null,
        has_more: false
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.total_comments).toBe(0)
      expect(result.results).toEqual([])
    })

    it('should throw COMMENTS_404_OAUTH_BUG for any 404 from comments.list regardless of code', async () => {
      // BUG #2: previously gated on NOTION_OAUTH_CLIENT_ID env var; now driven by
      // HTTP status (404) + tool context. This test covers the Notion-documented
      // object_not_found shape (no explicit status field).
      const notFoundError = new Error('Not found')
      ;(notFoundError as any).status = 404
      ;(notFoundError as any).code = 'object_not_found'
      mockNotion.comments.list.mockRejectedValue(notFoundError)

      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.toMatchObject({
        code: 'COMMENTS_404_OAUTH_BUG'
      })
    })

    it('should re-throw as NOT_FOUND when the error has no HTTP status', async () => {
      const notFoundError = new Error('Not found')
      ;(notFoundError as any).code = 'object_not_found'
      // No status → fall through to NOT_FOUND mapping (preserves prior behaviour
      // for SDKs that don't expose HTTP status).
      mockNotion.comments.list.mockRejectedValue(notFoundError)
      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
        message: 'Page or database not found'
      })
    })

    it('should re-throw non-object_not_found errors', async () => {
      const rateLimitError = new Error('Rate limited')
      ;(rateLimitError as any).code = 'rate_limited'
      mockNotion.comments.list.mockRejectedValue(rateLimitError)

      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.toThrow()

      // Should NOT be caught as COMMENTS_LIST_UNAVAILABLE
      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.not.toMatchObject({
        code: 'COMMENTS_LIST_UNAVAILABLE'
      })
    })

    it('should include display_name when present', async () => {
      mockNotion.comments.list.mockResolvedValue({
        results: [
          {
            id: 'comment-1',
            created_time: '2024-01-01',
            created_by: { id: 'user-1' },
            discussion_id: 'disc-1',
            rich_text: [{ type: 'text', text: { content: 'Hello' } }],
            display_name: 'John Doe',
            parent: { type: 'page_id', page_id: 'page-1' }
          }
        ],
        next_cursor: null,
        has_more: false
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.results[0].display_name).toBe('John Doe')
    })

    it('should throw without page_id', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'list' })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'page_id required for list action',
        suggestion: 'Provide page_id'
      })
    })

    it('should handle errors during pagination', async () => {
      mockNotion.comments.list
        .mockResolvedValueOnce({
          results: [
            {
              id: 'c1',
              created_time: '2024-01-01',
              created_by: { id: 'u1' },
              discussion_id: 'd1',
              rich_text: [],
              parent: { type: 'page_id', page_id: 'p1' }
            }
          ],
          has_more: true,
          next_cursor: 'next'
        })
        .mockRejectedValueOnce(new Error('Pagination failed'))

      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.toThrow('Pagination failed')
    })

    it('should merge page-level and inline comments from body blocks', async () => {
      mockNotion.blocks.children.list.mockResolvedValueOnce({
        results: [
          { id: 'block-1', type: 'paragraph', has_children: false },
          { id: 'block-2', type: 'heading_2', has_children: false }
        ],
        next_cursor: null,
        has_more: false
      })
      mockNotion.comments.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'page-1') {
          return {
            results: [
              {
                id: 'comment-page',
                created_time: '2024-01-01',
                created_by: { id: 'user-1' },
                discussion_id: 'disc-page',
                rich_text: [{ type: 'text', text: { content: 'Page comment' } }],
                parent: { type: 'page_id', page_id: 'page-1' }
              }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'block-2') {
          return {
            results: [
              {
                id: 'comment-inline',
                created_time: '2024-01-02',
                created_by: { id: 'user-2' },
                discussion_id: 'disc-inline',
                rich_text: [{ type: 'text', text: { content: 'Inline comment' } }],
                parent: { type: 'block_id', block_id: 'block-2' }
              }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        return { results: [], next_cursor: null, has_more: false }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.page_id).toBe('page-1')
      expect(result.total_comments).toBe(2)
      expect(result.results.map((c: any) => c.id)).toEqual(['comment-page', 'comment-inline'])
      expect(result.results[1].parent).toEqual({ type: 'block_id', block_id: 'block-2' })
      expect(mockNotion.blocks.children.list).toHaveBeenCalledWith({
        block_id: 'page-1',
        start_cursor: undefined,
        page_size: 100
      })
      expect(mockNotion.comments.list).toHaveBeenCalledWith({ block_id: 'block-1', start_cursor: undefined })
      expect(mockNotion.comments.list).toHaveBeenCalledWith({ block_id: 'block-2', start_cursor: undefined })
    })

    it('should recursively traverse nested body blocks including non-container types like to_do', async () => {
      mockNotion.blocks.children.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'page-1') {
          return {
            results: [
              { id: 'toggle-1', type: 'toggle', has_children: true },
              { id: 'todo-1', type: 'to_do', has_children: true }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'toggle-1') {
          return {
            results: [{ id: 'col-list-1', type: 'column_list', has_children: true }],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'col-list-1') {
          return {
            results: [{ id: 'col-1', type: 'column', has_children: true }],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'col-1') {
          return {
            results: [{ id: 'deep-p', type: 'paragraph', has_children: false }],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'todo-1') {
          return {
            results: [{ id: 'todo-child', type: 'paragraph', has_children: false }],
            next_cursor: null,
            has_more: false
          }
        }
        return { results: [], next_cursor: null, has_more: false }
      })
      mockNotion.comments.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'deep-p' || block_id === 'todo-child') {
          return {
            results: [
              {
                id: `comment-${block_id}`,
                created_time: '2024-01-03',
                created_by: { id: 'user-1' },
                discussion_id: `disc-${block_id}`,
                rich_text: [{ type: 'text', text: { content: `On ${block_id}` } }],
                parent: { type: 'block_id', block_id }
              }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        return { results: [], next_cursor: null, has_more: false }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.total_comments).toBe(2)
      expect(result.results.map((c: any) => c.id)).toEqual(['comment-deep-p', 'comment-todo-child'])
    })

    it('should skip child_page and child_database blocks during traversal and comment listing', async () => {
      mockNotion.blocks.children.list.mockResolvedValueOnce({
        results: [
          { id: 'child-page-1', type: 'child_page', has_children: true },
          { id: 'child-db-1', type: 'child_database', has_children: true },
          { id: 'p-1', type: 'paragraph', has_children: false }
        ],
        next_cursor: null,
        has_more: false
      })
      mockNotion.comments.list.mockResolvedValue({
        results: [],
        next_cursor: null,
        has_more: false
      })

      await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      const childrenCalls = mockNotion.blocks.children.list.mock.calls.map(([arg]) => arg.block_id)
      const commentsCalls = mockNotion.comments.list.mock.calls.map(([arg]) => arg.block_id)
      expect(childrenCalls).toEqual(['page-1'])
      expect(commentsCalls).toEqual(['page-1', 'p-1'])
    })

    it('should paginate both body blocks and block comments', async () => {
      mockNotion.blocks.children.list
        .mockResolvedValueOnce({
          results: [{ id: 'block-1', type: 'paragraph', has_children: false }],
          next_cursor: 'block-cursor-2',
          has_more: true
        })
        .mockResolvedValueOnce({
          results: [{ id: 'block-2', type: 'paragraph', has_children: false }],
          next_cursor: null,
          has_more: false
        })

      mockNotion.comments.list.mockImplementation(
        async ({ block_id, start_cursor }: { block_id: string; start_cursor?: string }) => {
          if (block_id === 'block-2' && !start_cursor) {
            return {
              results: [
                {
                  id: 'c-b2-1',
                  created_time: '2024-01-01',
                  created_by: { id: 'u1' },
                  discussion_id: 'd1',
                  rich_text: [{ type: 'text', text: { content: 'First' } }],
                  parent: { type: 'block_id', block_id: 'block-2' }
                }
              ],
              next_cursor: 'comment-cursor-2',
              has_more: true
            }
          }
          if (block_id === 'block-2' && start_cursor === 'comment-cursor-2') {
            return {
              results: [
                {
                  id: 'c-b2-2',
                  created_time: '2024-01-02',
                  created_by: { id: 'u1' },
                  discussion_id: 'd1',
                  rich_text: [{ type: 'text', text: { content: 'Second' } }],
                  parent: { type: 'block_id', block_id: 'block-2' }
                }
              ],
              next_cursor: null,
              has_more: false
            }
          }
          return { results: [], next_cursor: null, has_more: false }
        }
      )

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.total_comments).toBe(2)
      expect(result.results.map((c: any) => c.id)).toEqual(['c-b2-1', 'c-b2-2'])
    })

    it('should deduplicate comments returned under multiple block IDs', async () => {
      mockNotion.blocks.children.list.mockResolvedValueOnce({
        results: [{ id: 'block-1', type: 'paragraph', has_children: false }],
        next_cursor: null,
        has_more: false
      })
      const sharedComment = {
        id: 'comment-dup',
        created_time: '2024-01-01',
        created_by: { id: 'u1' },
        discussion_id: 'd1',
        rich_text: [{ type: 'text', text: { content: 'Shared' } }],
        parent: { type: 'page_id', page_id: 'page-1' }
      }
      mockNotion.comments.list.mockResolvedValue({
        results: [sharedComment],
        next_cursor: null,
        has_more: false
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.total_comments).toBe(1)
      expect(result.results).toHaveLength(1)
      expect(result.results[0].id).toBe('comment-dup')
    })

    it('should skip inaccessible nested blocks without failing the whole listing', async () => {
      mockNotion.blocks.children.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'page-1') {
          return {
            results: [
              { id: 'synced-unshared', type: 'synced_block', has_children: true },
              { id: 'block-gone', type: 'paragraph', has_children: false },
              { id: 'block-ok', type: 'paragraph', has_children: false }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'synced-unshared') {
          throw Object.assign(new Error('Restricted'), { code: 'restricted_resource' })
        }
        return { results: [], next_cursor: null, has_more: false }
      })
      mockNotion.comments.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'synced-unshared') {
          throw Object.assign(new Error('Restricted'), { code: 'restricted_resource' })
        }
        if (block_id === 'block-gone') {
          throw Object.assign(new Error('Not found'), { code: 'object_not_found' })
        }
        if (block_id === 'block-ok') {
          return {
            results: [
              {
                id: 'c-ok',
                created_time: '2024-01-01',
                created_by: { id: 'u1' },
                discussion_id: 'd1',
                rich_text: [{ type: 'text', text: { content: 'Still returned' } }],
                parent: { type: 'block_id', block_id: 'block-ok' }
              }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        return { results: [], next_cursor: null, has_more: false }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      expect(result.total_comments).toBe(1)
      expect(result.results[0].id).toBe('c-ok')
    })

    it('should propagate non-inaccessible errors from body block comments', async () => {
      mockNotion.blocks.children.list.mockResolvedValueOnce({
        results: [{ id: 'block-1', type: 'paragraph', has_children: false }],
        next_cursor: null,
        has_more: false
      })
      mockNotion.comments.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'block-1') {
          throw Object.assign(new Error('Rate limited'), { code: 'rate_limited' })
        }
        return { results: [], next_cursor: null, has_more: false }
      })

      await expect(
        commentsManage(mockNotion as any, {
          action: 'list',
          page_id: 'page-1'
        })
      ).rejects.toMatchObject({
        code: 'RATE_LIMITED'
      })
    })

    it('should stop recursing at max block depth and guard against cyclic block IDs', async () => {
      mockNotion.blocks.children.list.mockImplementation(async ({ block_id }: { block_id: string }) => {
        if (block_id === 'page-1') {
          return {
            results: [{ id: 'b1', type: 'toggle', has_children: true }],
            next_cursor: null,
            has_more: false
          }
        }
        if (block_id === 'b1') {
          return {
            results: [
              { id: 'b1', type: 'toggle', has_children: true },
              { id: 'b2', type: 'toggle', has_children: true }
            ],
            next_cursor: null,
            has_more: false
          }
        }
        const match = /^b(\d+)$/.exec(block_id)
        if (match) {
          const next = Number(match[1]) + 1
          return {
            results: [{ id: `b${next}`, type: 'toggle', has_children: true }],
            next_cursor: null,
            has_more: false
          }
        }
        return { results: [], next_cursor: null, has_more: false }
      })
      mockNotion.comments.list.mockResolvedValue({
        results: [],
        next_cursor: null,
        has_more: false
      })

      await commentsManage(mockNotion as any, {
        action: 'list',
        page_id: 'page-1'
      })

      const commentBlockIds = mockNotion.comments.list.mock.calls.map(([arg]) => arg.block_id)
      // depth 0: page-1 -> b1; depth 1: b2; depth 2: b3; depth 3: b4; depth 4: b5 (max depth 5 stops recursing into b5)
      expect(commentBlockIds).toEqual(['page-1', 'b1', 'b2', 'b3', 'b4', 'b5'])
    })
  })

  describe('get', () => {
    it('should retrieve a single comment', async () => {
      mockNotion.comments.retrieve.mockResolvedValue({
        id: 'comment-1',
        created_time: '2024-01-01',
        created_by: { id: 'user-1' },
        discussion_id: 'disc-1',
        rich_text: [{ type: 'text', text: { content: 'Test comment' } }],
        parent: { type: 'page_id', page_id: 'page-1' }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'get',
        comment_id: 'comment-1'
      })

      expect(result.action).toBe('get')
      expect(result.comment_id).toBe('comment-1')
      expect(result.created_time).toBe('2024-01-01')
      expect(result.created_by).toEqual({ id: 'user-1' })
      expect(result.discussion_id).toBe('disc-1')
      expect(result.text).toBe('Test comment')
      expect(result.rich_text).toEqual([{ type: 'text', text: { content: 'Test comment' } }])
      expect(result.parent).toEqual({ type: 'page_id', page_id: 'page-1' })
      expect(mockNotion.comments.retrieve).toHaveBeenCalledWith({
        comment_id: 'comment-1'
      })
    })

    it('should handle undefined rich_text with _note field', async () => {
      mockNotion.comments.retrieve.mockResolvedValue({
        id: 'comment-1',
        created_time: '2024-01-01',
        created_by: { id: 'user-1' },
        discussion_id: 'disc-1',
        rich_text: undefined,
        parent: { type: 'page_id', page_id: 'page-1' }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'get',
        comment_id: 'comment-1'
      })

      expect(result.text).toBe('')
      expect(result.rich_text).toBeUndefined()
      expect(result._note).toContain('rich_text unavailable')
    })

    it('should include display_name when present', async () => {
      mockNotion.comments.retrieve.mockResolvedValue({
        id: 'comment-1',
        created_time: '2024-01-01',
        created_by: { id: 'user-1' },
        discussion_id: 'disc-1',
        rich_text: [{ type: 'text', text: { content: 'Hello' } }],
        display_name: 'Jane Doe',
        parent: { type: 'page_id', page_id: 'page-1' }
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'get',
        comment_id: 'comment-1'
      })

      expect(result.display_name).toBe('Jane Doe')
    })

    it('should throw without comment_id', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'get' })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'comment_id required for get action',
        suggestion: 'Provide comment_id'
      })
    })

    it('should throw when Notion API returns an error', async () => {
      // enhanceError wraps via mapGenericError → preserves original message
      mockNotion.comments.retrieve.mockRejectedValue(new Error('Retrieve failed'))

      await expect(
        commentsManage(mockNotion as any, {
          action: 'get',
          comment_id: 'comment-1'
        })
      ).rejects.toMatchObject({
        message: 'Retrieve failed',
        code: 'UNKNOWN_ERROR'
      })
    })
  })

  describe('create (new discussion)', () => {
    it('should create a comment with page_id', async () => {
      mockNotion.comments.create.mockResolvedValue({
        id: 'comment-new',
        discussion_id: 'disc-new'
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'create',
        page_id: 'page-1',
        content: 'New comment'
      })

      expect(result.action).toBe('create')
      expect(result.comment_id).toBe('comment-new')
      expect(result.discussion_id).toBe('disc-new')
      expect(result.created).toBe(true)
      expect(mockNotion.comments.create).toHaveBeenCalledWith({
        rich_text: [
          expect.objectContaining({
            type: 'text',
            text: { content: 'New comment', link: null }
          })
        ],
        parent: { page_id: 'page-1' }
      })
    })

    it('should throw without content', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'create', page_id: 'page-1' })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'content required for create action',
        suggestion: 'Provide comment content'
      })
    })

    it('should throw without page_id or discussion_id', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'create', content: 'Hello' })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Either page_id or discussion_id is required for create action'
      })
    })

    it('should throw when Notion API returns an error', async () => {
      // Use UNAUTHORIZED code so retryWithBackoff throws immediately without delay
      const err = new Error('Create failed')
      ;(err as any).code = 'UNAUTHORIZED'
      mockNotion.comments.create.mockRejectedValue(err)

      // UNAUTHORIZED is wrapped via mapNotionError → "Invalid or missing Notion API token"
      await expect(
        commentsManage(mockNotion as any, {
          action: 'create',
          page_id: 'page-1',
          content: 'Hello'
        })
      ).rejects.toMatchObject({
        code: 'UNAUTHORIZED'
      })
    })
  })

  describe('create (reply)', () => {
    it('should create a reply with discussion_id', async () => {
      mockNotion.comments.create.mockResolvedValue({
        id: 'comment-reply',
        discussion_id: 'disc-1'
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'create',
        discussion_id: 'disc-1',
        content: 'Reply text'
      })

      expect(result.action).toBe('create')
      expect(result.comment_id).toBe('comment-reply')
      expect(result.discussion_id).toBe('disc-1')
      expect(result.created).toBe(true)
      expect(mockNotion.comments.create).toHaveBeenCalledWith({
        rich_text: [
          expect.objectContaining({
            type: 'text',
            text: { content: 'Reply text', link: null }
          })
        ],
        discussion_id: 'disc-1'
      })
      expect(mockNotion.comments.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ parent: expect.anything() })
      )
    })
  })

  describe('update', () => {
    it('should update a comment with new content', async () => {
      mockNotion.comments.update.mockResolvedValue({
        id: 'comment-1',
        rich_text: [{ type: 'text', text: { content: 'Updated comment' } }]
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'update',
        comment_id: 'comment-1',
        content: 'Updated comment'
      })

      expect(result).toEqual({
        action: 'update',
        comment_id: 'comment-1',
        text: 'Updated comment',
        updated: true
      })
      expect(mockNotion.comments.update).toHaveBeenCalledWith({
        comment_id: 'comment-1',
        rich_text: [
          expect.objectContaining({
            text: { content: 'Updated comment', link: null }
          })
        ]
      })
    })

    it('should throw if comment_id is missing', async () => {
      await expect(
        commentsManage(mockNotion as any, { action: 'update', content: 'New text' } as any)
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringContaining('comment_id required')
      })
    })

    it('should throw if content is missing', async () => {
      await expect(
        commentsManage(mockNotion as any, { action: 'update', comment_id: 'comment-1' } as any)
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringContaining('content required')
      })
    })
  })

  describe('delete', () => {
    it('should delete a comment', async () => {
      mockNotion.comments.delete.mockResolvedValue({
        id: 'comment-1',
        object: 'comment'
      })

      const result = await commentsManage(mockNotion as any, {
        action: 'delete',
        comment_id: 'comment-1'
      })

      expect(result).toEqual({
        action: 'delete',
        comment_id: 'comment-1',
        deleted: true
      })
      expect(mockNotion.comments.delete).toHaveBeenCalledWith({
        comment_id: 'comment-1'
      })
    })

    it('should throw if comment_id is missing', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'delete' } as any)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: expect.stringContaining('comment_id required')
      })
    })
  })

  describe('unknown action', () => {
    it('should throw on unsupported action', async () => {
      await expect(commentsManage(mockNotion as any, { action: 'invalid_action' as any })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR'
      })
    })
  })

  // BUG #2 RED TESTS: comments wrapper must surface OAuth 404 disambiguation
  // via HTTP status, not just code. Tests below must FAIL before the fix and
  // PASS after.
  describe('OAuth 404 disambiguation (HTTP-status based, no env gate)', () => {
    it('list: should report COMMENTS_404_OAUTH_BUG when status=404 even with NOTION_OAUTH_CLIENT_ID UNSET', async () => {
      const oauthBugError = Object.assign(new Error('404 Not Found'), {
        status: 404,
        code: 'object_not_found'
      })
      mockNotion.comments.list.mockRejectedValue(oauthBugError)

      const originalVal = process.env.NOTION_OAUTH_CLIENT_ID
      delete process.env.NOTION_OAUTH_CLIENT_ID
      try {
        await expect(
          commentsManage(mockNotion as any, {
            action: 'list',
            page_id: 'page-1'
          })
        ).rejects.toMatchObject({
          code: 'COMMENTS_404_OAUTH_BUG',
          suggestion: expect.stringMatching(/action="get".*comment_id|action="create".*discussion_id/s)
        })
      } finally {
        if (originalVal !== undefined) process.env.NOTION_OAUTH_CLIENT_ID = originalVal
      }
    })

    it('create: should report COMMENTS_404_OAUTH_BUG when status=404 (any code, e.g. restricted_resource)', async () => {
      // Use NOT_FOUND code so retryWithBackoff short-circuits on attempt 1.
      // status=404 + tool=comments still drives the new HTTP-status-based mapper path.
      const oauthBugError = Object.assign(new Error('404 Not Found'), {
        status: 404,
        code: 'NOT_FOUND'
      })
      mockNotion.comments.create.mockRejectedValue(oauthBugError)

      await expect(
        commentsManage(mockNotion as any, {
          action: 'create',
          page_id: 'page-1',
          content: 'Hello'
        })
      ).rejects.toMatchObject({
        code: 'COMMENTS_404_OAUTH_BUG',
        suggestion: expect.stringMatching(/action="get".*comment_id|action="create".*discussion_id/s)
      })
    })

    it('create: surfaces 404 disambiguation for arbitrary codes (retried path)', async () => {
      // restricted_resource is NOT in the retry stop-list, so retryWithBackoff will retry.
      // The test asserts the wrapper still emits COMMENTS_404_OAUTH_BUG after retries exhaust.
      const oauthBugError = Object.assign(new Error('404 Not Found'), {
        status: 404,
        code: 'restricted_resource'
      })
      mockNotion.comments.create.mockRejectedValue(oauthBugError)

      await expect(
        commentsManage(mockNotion as any, {
          action: 'create',
          page_id: 'page-1',
          content: 'Hello'
        })
      ).rejects.toMatchObject({
        code: 'COMMENTS_404_OAUTH_BUG'
      })
    }, 10_000)
  })

  // Note: verifyBlockExists was removed — its logic is no longer needed
  // since the code now directly re-throws the original error on object_not_found
})
