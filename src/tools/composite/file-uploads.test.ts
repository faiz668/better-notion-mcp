import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileUploads } from './file-uploads'

const mockNotion = {
  fileUploads: {
    create: vi.fn(),
    send: vi.fn(),
    complete: vi.fn(),
    retrieve: vi.fn(),
    list: vi.fn()
  }
}

describe('fileUploads', () => {
  beforeEach(() => {
    mockNotion.fileUploads.create.mockReset()
    mockNotion.fileUploads.send.mockReset()
    mockNotion.fileUploads.complete.mockReset()
    mockNotion.fileUploads.retrieve.mockReset()
    mockNotion.fileUploads.list.mockReset()
  })

  describe('create', () => {
    it('should create a file upload session', async () => {
      mockNotion.fileUploads.create.mockResolvedValue({
        id: 'upload-123',
        status: 'pending',
        filename: 'test.png',
        content_type: 'image/png',
        upload_url: 'https://upload.example.com/123'
      })

      const result = await fileUploads(mockNotion as any, {
        action: 'create',
        filename: 'test.png',
        content_type: 'image/png'
      })

      expect(result).toEqual({
        action: 'create',
        file_upload_id: 'upload-123',
        status: 'pending',
        filename: 'test.png',
        content_type: 'image/png',
        upload_url: 'https://upload.example.com/123',
        created: true
      })
      expect(mockNotion.fileUploads.create).toHaveBeenCalledWith({
        filename: 'test.png',
        content_type: 'image/png'
      })
    })

    it('should create with multi_part mode', async () => {
      mockNotion.fileUploads.create.mockResolvedValue({
        id: 'upload-456',
        status: 'pending',
        filename: 'large-file.zip',
        content_type: 'application/zip',
        upload_url: 'https://upload.example.com/456'
      })

      const result = await fileUploads(mockNotion as any, {
        action: 'create',
        filename: 'large-file.zip',
        content_type: 'application/zip',
        mode: 'multi_part',
        number_of_parts: 3
      })

      expect(result.file_upload_id).toBe('upload-456')
      expect(result.created).toBe(true)
      expect(mockNotion.fileUploads.create).toHaveBeenCalledWith({
        filename: 'large-file.zip',
        content_type: 'application/zip',
        mode: 'multi_part',
        number_of_parts: 3
      })
    })

    it('should throw without filename', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'create', content_type: 'image/png' })).rejects.toThrow(
        'filename is required'
      )
    })

    it('should throw without content_type', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'create', filename: 'test.png' })).rejects.toThrow(
        'content_type is required'
      )
    })
  })

  describe('send', () => {
    it('should send file content', async () => {
      const base64Content = Buffer.from('hello world').toString('base64')
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        content_type: 'text/plain',
        filename: 'test.txt'
      })
      mockNotion.fileUploads.send.mockResolvedValue({ status: 'uploaded' })

      const result = await fileUploads(mockNotion as any, {
        action: 'send',
        file_upload_id: 'upload-123',
        file_content: base64Content
      })

      expect(result).toEqual({
        action: 'send',
        file_upload_id: 'upload-123',
        part_number: undefined,
        status: 'uploaded'
      })
      // Should auto-retrieve content_type and filename from upload session
      expect(mockNotion.fileUploads.retrieve).toHaveBeenCalledWith({
        file_upload_id: 'upload-123'
      })
      const callArgs = mockNotion.fileUploads.send.mock.calls[0][0]
      expect(callArgs.file_upload_id).toBe('upload-123')
      expect(callArgs.file).toEqual({
        data: expect.any(Blob),
        filename: 'test.txt'
      })
    })

    it('should send with part_number', async () => {
      const base64Content = Buffer.from('part data').toString('base64')
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        content_type: 'application/zip',
        filename: 'large-file.zip'
      })
      mockNotion.fileUploads.send.mockResolvedValue({ status: 'uploaded' })

      const result = await fileUploads(mockNotion as any, {
        action: 'send',
        file_upload_id: 'upload-123',
        file_content: base64Content,
        part_number: 2
      })

      expect(result.part_number).toBe(2)
      const callArgs = mockNotion.fileUploads.send.mock.calls[0][0]
      expect(callArgs.file_upload_id).toBe('upload-123')
      expect(callArgs.file).toEqual({
        data: expect.any(Blob),
        filename: 'large-file.zip'
      })
      expect(callArgs.part_number).toBe('2')
    })

    it('should use provided content_type and filename without calling retrieve', async () => {
      const base64Content = Buffer.from('data').toString('base64')
      mockNotion.fileUploads.send.mockResolvedValue({ status: 'uploaded' })

      await fileUploads(mockNotion as any, {
        action: 'send',
        file_upload_id: 'upload-123',
        file_content: base64Content,
        content_type: 'image/png',
        filename: 'screenshot.png'
      })

      // Should NOT call retrieve when both content_type and filename are provided
      expect(mockNotion.fileUploads.retrieve).not.toHaveBeenCalled()
      const callArgs = mockNotion.fileUploads.send.mock.calls[0][0]
      expect(callArgs.file.filename).toBe('screenshot.png')
    })

    it('should throw without file_upload_id', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'send', file_content: 'abc' })).rejects.toThrow(
        'file_upload_id is required'
      )
    })

    it('should throw without file_content', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'send', file_upload_id: 'upload-123' })).rejects.toThrow(
        'file_content is required'
      )
    })

    it('should throw with invalid base64 content', async () => {
      await expect(
        fileUploads(mockNotion as any, {
          action: 'send',
          file_upload_id: 'upload-123',
          file_content: 'invalid-base64!'
        })
      ).rejects.toThrow('file_content is not valid base64 encoding')
    })
  })

  describe('complete', () => {
    it('should complete a multi-part pending upload', async () => {
      // pending + multi_part => must hit SDK complete()
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        id: 'upload-123',
        status: 'pending',
        mode: 'multi_part'
      })
      mockNotion.fileUploads.complete.mockResolvedValue({ status: 'uploaded' })

      const result = await fileUploads(mockNotion as any, {
        action: 'complete',
        file_upload_id: 'upload-123'
      })

      expect(result).toEqual({
        action: 'complete',
        file_upload_id: 'upload-123',
        status: 'uploaded',
        completed: true
      })
      expect(mockNotion.fileUploads.retrieve).toHaveBeenCalledWith({
        file_upload_id: 'upload-123'
      })
      expect(mockNotion.fileUploads.complete).toHaveBeenCalledTimes(1)
      expect(mockNotion.fileUploads.complete).toHaveBeenCalledWith({
        file_upload_id: 'upload-123'
      })
    })

    it('should be a no-op when upload is already finalized by send()', async () => {
      // Live Notion API: single-part send() auto-finalizes status='uploaded'.
      // complete() is multi-part-only per current Notion API; calling it on an
      // already-uploaded session returns 400. Wrapper must short-circuit.
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        id: 'upload-123',
        status: 'uploaded'
      })

      const result = await fileUploads(mockNotion as any, {
        action: 'complete',
        file_upload_id: 'upload-123'
      })

      expect(result.completed).toBe(true)
      expect(result.status).toBe('uploaded')
      expect(result.file_upload_id).toBe('upload-123')
      expect(result.action).toBe('complete')
      expect(result.note).toMatch(/already finalized/i)
      // SDK complete() must NEVER be called when status is already 'uploaded'
      expect(mockNotion.fileUploads.complete).not.toHaveBeenCalled()
    })

    it('should not throw and skip SDK call when status is already uploaded (live Notion 400 contract)', async () => {
      // Mirrors the live Notion API contract:
      //   POST /v1/file_uploads/{id}/complete on an already-uploaded session
      //   returns 400. The wrapper must NOT propagate that error.
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        id: 'upload-456',
        status: 'uploaded'
      })

      await expect(
        fileUploads(mockNotion as any, {
          action: 'complete',
          file_upload_id: 'upload-456'
        })
      ).resolves.toMatchObject({ completed: true, status: 'uploaded' })

      expect(mockNotion.fileUploads.complete).not.toHaveBeenCalled()
    })

    it('should throw UNEXPECTED_STATE on status other than uploaded or pending+multi_part', async () => {
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        id: 'upload-789',
        status: 'failed'
      })

      await expect(
        fileUploads(mockNotion as any, {
          action: 'complete',
          file_upload_id: 'upload-789'
        })
      ).rejects.toThrow(/Cannot complete upload in status 'failed'/)
      expect(mockNotion.fileUploads.complete).not.toHaveBeenCalled()
    })

    it('should throw without file_upload_id', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'complete' })).rejects.toThrow('file_upload_id is required')
    })
  })

  describe('retrieve', () => {
    it('should retrieve file upload details', async () => {
      mockNotion.fileUploads.retrieve.mockResolvedValue({
        id: 'upload-123',
        status: 'uploaded',
        filename: 'test.png',
        content_type: 'image/png',
        created_time: '2025-01-01T00:00:00.000Z'
      })

      const result = await fileUploads(mockNotion as any, {
        action: 'retrieve',
        file_upload_id: 'upload-123'
      })

      expect(result).toEqual({
        action: 'retrieve',
        file_upload_id: 'upload-123',
        status: 'uploaded',
        filename: 'test.png',
        content_type: 'image/png',
        created_time: '2025-01-01T00:00:00.000Z'
      })
      expect(mockNotion.fileUploads.retrieve).toHaveBeenCalledWith({
        file_upload_id: 'upload-123'
      })
    })

    it('should throw without file_upload_id', async () => {
      await expect(fileUploads(mockNotion as any, { action: 'retrieve' })).rejects.toThrow('file_upload_id is required')
    })
  })

  describe('list', () => {
    it('should list all file uploads', async () => {
      mockNotion.fileUploads.list.mockResolvedValue({
        results: [
          { id: 'f1', filename: 'a.png', content_type: 'image/png', status: 'uploaded', created_time: '2025-01-01' },
          {
            id: 'f2',
            filename: 'b.pdf',
            content_type: 'application/pdf',
            status: 'pending',
            created_time: '2025-01-02'
          }
        ],
        next_cursor: null,
        has_more: false
      })

      const result = await fileUploads(mockNotion as any, { action: 'list' })

      expect(result.action).toBe('list')
      expect(result.total).toBe(2)
      expect(result.file_uploads).toEqual([
        {
          file_upload_id: 'f1',
          filename: 'a.png',
          content_type: 'image/png',
          status: 'uploaded',
          created_time: '2025-01-01'
        },
        {
          file_upload_id: 'f2',
          filename: 'b.pdf',
          content_type: 'application/pdf',
          status: 'pending',
          created_time: '2025-01-02'
        }
      ])
      expect(mockNotion.fileUploads.list).toHaveBeenCalledWith({
        start_cursor: undefined,
        page_size: 100
      })
    })

    it('should respect limit', async () => {
      mockNotion.fileUploads.list.mockResolvedValue({
        results: [
          { id: 'f1', filename: 'a.png', content_type: 'image/png', status: 'uploaded', created_time: '2025-01-01' },
          {
            id: 'f2',
            filename: 'b.pdf',
            content_type: 'application/pdf',
            status: 'pending',
            created_time: '2025-01-02'
          },
          { id: 'f3', filename: 'c.jpg', content_type: 'image/jpeg', status: 'uploaded', created_time: '2025-01-03' }
        ],
        next_cursor: null,
        has_more: false
      })

      const result = await fileUploads(mockNotion as any, { action: 'list', limit: 2 })

      expect(result.total).toBe(2)
      expect(result.file_uploads).toHaveLength(2)
      expect(result.file_uploads[0].file_upload_id).toBe('f1')
      expect(result.file_uploads[1].file_upload_id).toBe('f2')
    })
  })

  it('should throw on unknown action with tool name', async () => {
    await expect(fileUploads(mockNotion as any, { action: 'invalid' as any })).rejects.toThrow(
      "Unknown action: 'invalid' for file_uploads."
    )
  })

  it('should suggest closest match for typo in action', async () => {
    // 'cretate' is one typo away from 'create'
    await expect(fileUploads(mockNotion as any, { action: 'cretate' as any })).rejects.toThrow("Did you mean 'create'?")
  })

  describe('get_file_content', () => {
    const dnsMod = { lookup: vi.fn() }

    it('returns utf-8 text for text/json/svg content types and strips signed query string from returned url', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response('hello notion', {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8', 'content-length': '12' }
        })
      )
      dnsMod.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

      const { getFileContent } = await import('./file-uploads')
      const res = await getFileContent(
        { action: 'get_file_content', url: 'https://example.com/files/note.txt?X-Amz-Signature=secret#frag' },
        { fetchFn: fetchMock, lookupFn: dnsMod.lookup }
      )

      expect(res).toEqual({
        action: 'get_file_content',
        url: 'https://example.com/files/note.txt',
        content_type: 'text/plain; charset=utf-8',
        size_bytes: 12,
        encoding: 'utf-8',
        content: 'hello notion'
      })
      expect(fetchMock).toHaveBeenCalledWith(
        'https://example.com/files/note.txt?X-Amz-Signature=secret#frag',
        expect.objectContaining({ redirect: 'manual' })
      )
    })

    it('returns base64 for binary content types', async () => {
      const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      )
      dnsMod.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

      const { getFileContent } = await import('./file-uploads')
      const res = await getFileContent(
        { action: 'get_file_content', url: 'https://example.com/image.png' },
        { fetchFn: fetchMock, lookupFn: dnsMod.lookup }
      )

      expect(res.encoding).toBe('base64')
      expect(res.content_type).toBe('image/png')
      expect(res.size_bytes).toBe(4)
      expect(res.content).toBe(Buffer.from(bytes).toString('base64'))
    })

    it('rejects missing url, non-https url, and DNS resolving to private/metadata IP', async () => {
      const { getFileContent } = await import('./file-uploads')
      await expect(getFileContent({ action: 'get_file_content' })).rejects.toThrow(/url is required/i)
      await expect(getFileContent({ action: 'get_file_content', url: 'http://example.com/a.txt' })).rejects.toThrow(
        /https/i
      )

      const fetchMock = vi.fn()
      dnsMod.lookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }])
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://rebind.example.com/secret' },
          { fetchFn: fetchMock, lookupFn: dnsMod.lookup }
        )
      ).rejects.toThrow(/private|reserved|blocked/i)
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('validates redirects and rejects redirect to http or private IP or exceeding max redirects', async () => {
      const { getFileContent } = await import('./file-uploads')
      dnsMod.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

      const redirectToHttp = vi.fn().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: 'http://example.com/downgrade' }
        })
      )
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://example.com/start' },
          { fetchFn: redirectToHttp, lookupFn: dnsMod.lookup }
        )
      ).rejects.toThrow(/https/i)

      const tooManyRedirects = vi.fn().mockResolvedValue(
        new Response(null, {
          status: 302,
          headers: { location: 'https://example.com/loop' }
        })
      )
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://example.com/start' },
          { fetchFn: tooManyRedirects, lookupFn: dnsMod.lookup }
        )
      ).rejects.toThrow(/redirect/i)
    })

    it('rejects files over 5 MiB via Content-Length or streaming body', async () => {
      const { getFileContent } = await import('./file-uploads')
      dnsMod.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
      const overLimit = 5 * 1024 * 1024 + 1

      const bigHeaderFetch = vi.fn().mockResolvedValue(
        new Response('small', {
          status: 200,
          headers: { 'content-type': 'text/plain', 'content-length': String(overLimit) }
        })
      )
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://example.com/big.txt' },
          { fetchFn: bigHeaderFetch, lookupFn: dnsMod.lookup }
        )
      ).rejects.toThrow(/bytes limit|too large/i)

      const bigStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(3 * 1024 * 1024))
          controller.enqueue(new Uint8Array(3 * 1024 * 1024))
          controller.close()
        }
      })
      const bigStreamFetch = vi.fn().mockResolvedValue(
        new Response(bigStream, {
          status: 200,
          headers: { 'content-type': 'application/octet-stream' }
        })
      )
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://example.com/big.bin' },
          { fetchFn: bigStreamFetch, lookupFn: dnsMod.lookup }
        )
      ).rejects.toThrow(/bytes limit|too large/i)
    })

    it('maps TimeoutError DOMException to TIMEOUT NotionMCPError', async () => {
      const { getFileContent } = await import('./file-uploads')
      dnsMod.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

      const timeoutFetch = vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'))
      await expect(
        getFileContent(
          { action: 'get_file_content', url: 'https://example.com/slow.txt' },
          { fetchFn: timeoutFetch, lookupFn: dnsMod.lookup, timeoutMs: 50 }
        )
      ).rejects.toMatchObject({ code: 'TIMEOUT' })
    })
  })
})
