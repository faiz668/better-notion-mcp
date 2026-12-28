/**
 * File Uploads Composite Tool
 * Upload, manage, and retrieve files in Notion
 * Maps to: POST/GET /v1/file_uploads endpoints (API 2025-09-03)
 */

import { lookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import type { Client } from '@notionhq/client'
import { NotionMCPError, throwUnknownAction, withErrorHandling } from '../helpers/errors.js'
import { isValidBase64 } from '../helpers/id.js'
import { autoPaginate } from '../helpers/pagination.js'
import { isPrivateOrReservedIp, isSafeExternalDownloadUrl } from '../helpers/security.js'

// Maximum file size per upload request (10MB) to prevent OOM
const MAX_FILE_SIZE_MB = 10
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024

// Download limits for get_file_content (aligned with official notion-get-file-content 5 MiB cap)
const MAX_DOWNLOAD_SIZE_BYTES = 5 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 3

export interface GetFileContentOptions {
  fetchFn?: typeof fetch
  lookupFn?: (hostname: string, options: { all: true; verbatim: true }) => Promise<Array<{ address: string }>>
  timeoutMs?: number
  maxBytes?: number
}

export interface FileUploadsInput {
  action: 'create' | 'send' | 'complete' | 'retrieve' | 'list' | 'get_file_content'

  // Common params
  file_upload_id?: string

  // Create params
  filename?: string
  content_type?: string
  mode?: 'single' | 'multi_part'
  number_of_parts?: number

  // Send params
  part_number?: number
  file_content?: string // Base64 encoded content for send action

  // Read params
  url?: string // Signed HTTPS URL for get_file_content action

  // List params
  limit?: number
}

/**
 * Unified file uploads tool - handles all file upload operations
 * Maps to: /v1/file_uploads endpoints
 */
export async function fileUploads(notion: Client, input: FileUploadsInput): Promise<any> {
  return withErrorHandling(async () => {
    switch (input.action) {
      case 'create':
        return await createFileUpload(notion, input)

      case 'send':
        return await sendFileUpload(notion, input)

      case 'complete':
        return await completeFileUpload(notion, input)

      case 'retrieve':
        return await retrieveFileUpload(notion, input)

      case 'list':
        return await listFileUploads(notion, input)

      case 'get_file_content':
        return await getFileContent(input)

      default:
        throwUnknownAction(
          input.action,
          ['create', 'send', 'complete', 'retrieve', 'list', 'get_file_content'],
          'file_uploads'
        )
    }
  })()
}

/**
 * Create a file upload session
 * Maps to: POST /v1/file_uploads
 */
async function createFileUpload(notion: Client, input: FileUploadsInput): Promise<any> {
  if (!input.filename) {
    throw new NotionMCPError('filename is required for create action', 'VALIDATION_ERROR', 'Provide filename')
  }

  if (!input.content_type) {
    throw new NotionMCPError(
      'content_type is required for create action',
      'VALIDATION_ERROR',
      'Provide content_type (e.g., "image/png", "application/pdf")'
    )
  }

  const params: any = {
    filename: input.filename,
    content_type: input.content_type
  }

  if (input.mode === 'multi_part' && input.number_of_parts) {
    params.mode = 'multi_part'
    params.number_of_parts = input.number_of_parts
  }

  const response: any = await notion.fileUploads.create(params)

  return {
    action: 'create',
    file_upload_id: response.id,
    status: response.status,
    filename: response.filename,
    content_type: response.content_type,
    upload_url: response.upload_url,
    created: true
  }
}

/**
 * Send file data to an upload session
 * Maps to: POST /v1/file_uploads/{id}/send
 */
async function sendFileUpload(notion: Client, input: FileUploadsInput): Promise<any> {
  if (!input.file_upload_id) {
    throw new NotionMCPError(
      'file_upload_id is required for send action',
      'VALIDATION_ERROR',
      'Provide file_upload_id from create step'
    )
  }

  if (!input.file_content) {
    throw new NotionMCPError(
      'file_content is required for send action',
      'VALIDATION_ERROR',
      'Provide base64-encoded file content'
    )
  }

  // Check file size before processing to prevent OOM (cheap length check first)
  const approximateSize = (input.file_content.length * 3) / 4
  if (approximateSize > MAX_FILE_SIZE_BYTES) {
    throw new NotionMCPError(
      `File content exceeds maximum size of ${MAX_FILE_SIZE_MB}MB per request.`,
      'VALIDATION_ERROR',
      "Split the file into smaller parts and use the 'part_number' parameter for multi-part upload."
    )
  }

  // Validate base64 format after size check (regex is more expensive)
  if (!isValidBase64(input.file_content)) {
    throw new NotionMCPError(
      'file_content is not valid base64 encoding',
      'VALIDATION_ERROR',
      'Encode the file as base64 first. Example: Buffer.from(fileBytes).toString("base64"). The string must only contain A-Z, a-z, 0-9, +, /, and = padding.'
    )
  }

  // Auto-retrieve content_type and filename from upload session if not provided
  let contentType = input.content_type
  let filename = input.filename
  if (!contentType || !filename) {
    const uploadInfo: any = await notion.fileUploads.retrieve({
      file_upload_id: input.file_upload_id
    })
    contentType = contentType || uploadInfo.content_type || 'application/octet-stream'
    filename = filename || uploadInfo.filename || 'file'
  }

  const fileBuffer = Buffer.from(input.file_content, 'base64')
  const blob = new Blob([fileBuffer], { type: contentType })

  const params: any = {
    file_upload_id: input.file_upload_id,
    file: { data: blob, filename }
  }

  if (input.part_number !== undefined) {
    params.part_number = String(input.part_number)
  }

  const response: any = await notion.fileUploads.send(params)

  return {
    action: 'send',
    file_upload_id: input.file_upload_id,
    part_number: input.part_number,
    status: response.status || 'sent'
  }
}

/**
 * Complete a file upload session.
 *
 * Idempotent and mode-aware: Notion's `complete` endpoint is multi-part-only.
 * Single-part uploads auto-finalize to `status='uploaded'` inside `send()`,
 * so calling `complete()` afterwards returns 400 from the live API. We
 * retrieve current state first and short-circuit when the upload is already
 * finalized.
 *
 * Maps to: POST /v1/file_uploads/{id}/complete
 */
async function completeFileUpload(notion: Client, input: FileUploadsInput): Promise<any> {
  if (!input.file_upload_id) {
    throw new NotionMCPError(
      'file_upload_id is required for complete action',
      'VALIDATION_ERROR',
      'Provide file_upload_id'
    )
  }

  // Step 1: check current status so we don't call SDK when not needed.
  const current: any = await notion.fileUploads.retrieve({
    file_upload_id: input.file_upload_id
  })

  // Step 2: already finalized by single-part send() — synthetic success.
  if (current.status === 'uploaded') {
    return {
      action: 'complete',
      file_upload_id: input.file_upload_id,
      status: 'uploaded',
      completed: true,
      note: 'Upload already finalized by send(); complete() is multi-part-only.'
    }
  }

  // Step 3: still in progress and multi-part — finalize via SDK.
  if (current.status === 'pending' && current.mode === 'multi_part') {
    const response: any = await notion.fileUploads.complete({
      file_upload_id: input.file_upload_id
    })
    return {
      action: 'complete',
      file_upload_id: input.file_upload_id,
      status: response.status || 'uploaded',
      completed: true
    }
  }

  // Step 4: any other state (failed, expired, single-pending, ...) is not safe to finalize.
  throw new NotionMCPError(
    `Cannot complete upload in status '${current.status}'`,
    'UNEXPECTED_STATE',
    'Check upload status with retrieve() and verify mode is multi_part if needed.'
  )
}

/**
 * Retrieve file upload details
 * Maps to: GET /v1/file_uploads/{id}
 */
async function retrieveFileUpload(notion: Client, input: FileUploadsInput): Promise<any> {
  if (!input.file_upload_id) {
    throw new NotionMCPError(
      'file_upload_id is required for retrieve action',
      'VALIDATION_ERROR',
      'Provide file_upload_id'
    )
  }

  const response: any = await notion.fileUploads.retrieve({
    file_upload_id: input.file_upload_id
  })

  return {
    action: 'retrieve',
    file_upload_id: response.id,
    status: response.status,
    filename: response.filename,
    content_type: response.content_type,
    created_time: response.created_time
  }
}

/**
 * List all file uploads
 * Maps to: GET /v1/file_uploads
 */
async function listFileUploads(notion: Client, input: FileUploadsInput): Promise<any> {
  const allResults = await autoPaginate(async (cursor) => {
    const response: any = await notion.fileUploads.list({
      start_cursor: cursor,
      page_size: 100
    })
    return {
      results: response.results,
      next_cursor: response.next_cursor,
      has_more: response.has_more
    }
  })

  const results = input.limit ? allResults.slice(0, input.limit) : allResults

  return {
    action: 'list',
    total: results.length,
    file_uploads: results.map((f: any) => ({
      file_upload_id: f.id,
      filename: f.filename,
      content_type: f.content_type,
      status: f.status,
      created_time: f.created_time
    }))
  }
}

function isTextContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase()
  if (mime.startsWith('text/')) return true
  if (
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript' ||
    mime === 'application/x-yaml' ||
    mime === 'application/yaml' ||
    mime === 'application/csv'
  ) {
    return true
  }
  return mime.endsWith('+json') || mime.endsWith('+xml')
}

interface ResolvedDownloadTarget {
  parsed: URL
  pinnedAddress?: string
  pinnedFamily?: 4 | 6
}

async function assertDownloadTargetAllowed(
  rawUrl: string,
  lookupFn: (hostname: string, options: { all: true; verbatim: true }) => Promise<Array<{ address: string }>>
): Promise<ResolvedDownloadTarget> {
  if (!isSafeExternalDownloadUrl(rawUrl)) {
    throw new NotionMCPError(
      'Download URL is not allowed (must be a public https:// URL without credentials or private/internal host)',
      'VALIDATION_ERROR',
      'Provide a valid public https:// signed file URL from Notion.'
    )
  }

  const parsed = new URL(rawUrl)
  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')

  if (isIP(hostname) !== 0) {
    return { parsed }
  }

  const records = await lookupFn(hostname, { all: true, verbatim: true })
  if (!records || records.length === 0) {
    throw new NotionMCPError('Failed to resolve download hostname', 'NETWORK_ERROR', 'Verify the file URL is valid.')
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new NotionMCPError(
        'Download URL resolves to a private or reserved IP address and is blocked',
        'VALIDATION_ERROR',
        'Only public HTTPS file URLs are allowed.'
      )
    }
  }

  const first = records[0]
  const family = isIP(first.address)
  return {
    parsed,
    pinnedAddress: first.address,
    pinnedFamily: family === 6 ? 6 : 4
  }
}

/**
 * Perform an HTTPS GET pinned to a pre-validated IP address (eliminates DNS rebinding TOCTOU).
 * Preserves the original Host header and TLS SNI servername.
 */
function pinnedHttpsGet(target: ResolvedDownloadTarget, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      target.parsed,
      {
        method: 'GET',
        signal,
        servername: target.parsed.hostname,
        ...(target.pinnedAddress
          ? {
              lookup: (_host, _opts, cb) => {
                cb(null, target.pinnedAddress!, target.pinnedFamily ?? 4)
              }
            }
          : {})
      },
      (res) => {
        const headers = new Headers()
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const v of value) headers.append(key, v)
          } else if (value !== undefined) {
            headers.set(key, value)
          }
        }
        const status = res.statusCode ?? 502
        const hasBody = status !== 204 && status !== 304
        const body = hasBody ? (Readable.toWeb(res) as ReadableStream<Uint8Array>) : null
        resolve(new Response(body, { status, headers }))
      }
    )
    req.on('error', reject)
    req.end()
  })
}

async function cancelBodySafely(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {})
}

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length')?.trim()
  if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
    const declaredLength = Number(contentLengthHeader)
    if (declaredLength > maxBytes) {
      await cancelBodySafely(response)
      throw new NotionMCPError(
        `File is too large (${declaredLength} bytes exceeds ${maxBytes} bytes limit)`,
        'FILE_TOO_LARGE',
        'Provide the download link directly to the user instead of reading the file inline.'
      )
    }
  }

  if (!response.body) {
    return Buffer.alloc(0)
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new NotionMCPError(
          `File is too large (exceeds ${maxBytes} bytes limit)`,
          'FILE_TOO_LARGE',
          'Provide the download link directly to the user instead of reading the file inline.'
        )
      }
      chunks.push(value)
    }
  }

  return Buffer.concat(chunks, totalBytes)
}

/**
 * Download and return file content from a public HTTPS (e.g. Notion signed) URL.
 * Defends against SSRF (HTTPS-only, private/metadata IP + pinned DNS lookup to avoid
 * DNS rebinding TOCTOU, manual redirect re-validation), enforces an overall timeout
 * and 5 MiB size limit (aligned with notion-get-file-content), cancels unconsumed
 * response bodies, and strips signed query strings/fragments from returned URL metadata.
 */
export async function getFileContent(input: FileUploadsInput, options: GetFileContentOptions = {}): Promise<any> {
  if (!input.url) {
    throw new NotionMCPError(
      'url is required for get_file_content action',
      'VALIDATION_ERROR',
      'Provide a signed HTTPS file URL (e.g. from blocks or pages file properties).'
    )
  }

  const customFetch = options.fetchFn
  const lookupFn = options.lookupFn ?? lookup
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? MAX_DOWNLOAD_SIZE_BYTES
  const deadlineSignal = AbortSignal.timeout(timeoutMs)

  let currentUrl = input.url
  let response: Response | undefined

  try {
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const target = await assertDownloadTargetAllowed(currentUrl, lookupFn)
      response = customFetch
        ? await customFetch(target.parsed.toString(), {
            method: 'GET',
            redirect: 'manual',
            signal: deadlineSignal
          })
        : await pinnedHttpsGet(target, deadlineSignal)

      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        const location = response.headers.get('location')
        await cancelBodySafely(response)
        if (!location) {
          throw new NotionMCPError(
            `Redirect response (${response.status}) missing Location header`,
            'NETWORK_ERROR',
            'Use the direct signed file URL from Notion.'
          )
        }
        if (redirects === MAX_REDIRECTS) {
          throw new NotionMCPError(
            `Too many redirects (exceeded maximum of ${MAX_REDIRECTS})`,
            'VALIDATION_ERROR',
            'Use the direct signed file URL from Notion.'
          )
        }
        currentUrl = new URL(location, target.parsed).toString()
        continue
      }

      break
    }

    if (!response) {
      throw new NotionMCPError('No response received while downloading file', 'NETWORK_ERROR', 'Retry the request.')
    }

    if (!response.ok) {
      await cancelBodySafely(response)
      throw new NotionMCPError(
        `Failed to download file (HTTP ${response.status})`,
        response.status === 403 || response.status === 404 ? 'NOT_FOUND' : 'NETWORK_ERROR',
        'Verify the file URL is reachable. If using a Notion signed URL, it expires after ~1 hour — re-fetch the block/page for a fresh URL.'
      )
    }

    const buffer = await readBodyWithLimit(response, maxBytes)
    const contentType = response.headers.get('content-type') || 'application/octet-stream'
    const isText = isTextContentType(contentType)
    const finalParsed = new URL(currentUrl)

    return {
      action: 'get_file_content',
      url: `${finalParsed.origin}${finalParsed.pathname}`,
      content_type: contentType,
      size_bytes: buffer.byteLength,
      encoding: isText ? 'utf-8' : 'base64',
      content: isText ? buffer.toString('utf-8') : buffer.toString('base64')
    }
  } catch (error: any) {
    if (error instanceof NotionMCPError) throw error
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new NotionMCPError(
        `File download timed out after ${timeoutMs}ms`,
        'TIMEOUT',
        'Retry later or provide the download link directly to the user.'
      )
    }
    throw error
  }
}
