// A bounded response fits the encrypted link; consumers write each chunk before asking for more.
// When `callBinary` is supplied, chunks travel as raw Uint8Array sidecars (no base64/atob) and
// a bounded 2-chunk pipeline hides relay RTT without exceeding ~512 KiB–1 MiB in flight.

function decodeBase64Bytes(b64) {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const raw = atob(b64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i)
  return out
}

function checkDownload(signal) {
  if (signal.aborted) throw signal.reason ?? new Error('Download cancelled')
}

function waitForRetry(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('Download cancelled'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

/**
 * @param {(endpoint: string, payload: object, signal?: AbortSignal) => Promise<any>} call
 * @param {object} target
 * @param {{
 *   callBinary?: (endpoint: string, payload: object, binary?: Uint8Array, options?: { signal?: AbortSignal }) => Promise<{ value: any, binary?: Uint8Array }>,
 *   signal?: AbortSignal,
 *   pipeline?: number,
 *   onProgress?: (loaded: number, total: number) => void,
 * }} [options]
 */
export async function* fileChunks(call, target, options = {}) {
  const { callBinary, signal, onProgress } = options
  const pipeline = Math.max(1, Math.min(2, Number.isInteger(options.pipeline) ? options.pipeline : (callBinary ? 2 : 1)))

  const internalAbort = new AbortController()
  const onCallerAbort = () => internalAbort.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) internalAbort.abort(signal.reason)
    else signal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const effectiveSignal = internalAbort.signal

  const fetchChunk = async (offset, version, chunkSignal = effectiveSignal) => {
    const request = { ...target, offset, ...(version === undefined ? {} : { version }) }
    for (let attempt = 0; ; attempt++) {
      checkDownload(chunkSignal)
      try {
        const { value: part, binary } = callBinary
          ? await callBinary('file-download', { ...request, binary: true }, undefined, { signal: chunkSignal })
          : { value: await call('file-download', request, chunkSignal) }
        checkDownload(chunkSignal)
        return { part, bytes: binary instanceof Uint8Array ? binary : decodeBase64Bytes(part.bytes ?? '') }
      } catch (error) {
        // Web marks transport failures; the phone link reports them by code.
        const dropped = error?.transport === true || ['RPC_TIMEOUT', 'TRANSPORT_CLOSED', 'link/offline'].includes(error?.code)
        if (!dropped || attempt >= 2 || chunkSignal.aborted || error?.name === 'AbortError' || error?.code === 'RPC_ABORTED') throw error
        await waitForRetry(300 * (attempt + 1), chunkSignal)
      }
    }
  }

  try {
    // First chunk discovers total size, chunk step, and version.
    const first = await fetchChunk(0, undefined)
    if (first.part.nextOffset === undefined) {
      onProgress?.(first.bytes.length, first.part.size ?? first.bytes.length)
      yield { ...first.part, data: first.bytes }
      return
    }
    if (first.part.nextOffset !== first.bytes.length || (first.part.done !== true && first.bytes.length === 0)) {
      throw new Error('This file is no longer available')
    }
    const totalSize = first.part.size
    const version = first.part.version
    const chunkStep = first.bytes.length
    onProgress?.(first.part.nextOffset, totalSize ?? first.part.nextOffset)
    yield { ...first.part, data: first.bytes }
    if (first.part.done === true) return

    let expectedOffset = first.part.nextOffset
    const canPipeline = pipeline > 1 && Number.isSafeInteger(totalSize) && totalSize > expectedOffset && chunkStep > 0

    if (canPipeline) {
      // Bounded sliding-window prefetch (max 2 chunks in flight) yields chunks strictly in order.
      const queue = []
      let nextReqOffset = expectedOffset
      let fellBackToSequential = false
      const enqueue = () => {
        while (queue.length < pipeline && nextReqOffset < totalSize) {
          const reqOffset = nextReqOffset
          nextReqOffset += chunkStep
          const itemAbort = new AbortController()
          const onParentAbort = () => itemAbort.abort(effectiveSignal.reason)
          if (effectiveSignal.aborted) itemAbort.abort(effectiveSignal.reason)
          else effectiveSignal.addEventListener('abort', onParentAbort, { once: true })
          const promise = fetchChunk(reqOffset, version, itemAbort.signal).finally(() => {
            effectiveSignal.removeEventListener('abort', onParentAbort)
          })
          // Prevent unhandled rejection if an earlier chunk fails before this one is awaited.
          promise.catch(() => {})
          queue.push({ reqOffset, promise, abort: () => itemAbort.abort() })
        }
      }

      enqueue()
      try {
        while (queue.length > 0) {
          const head = queue.shift()
          const { part, bytes } = await head.promise
          checkDownload(effectiveSignal)
          if (part.nextOffset !== expectedOffset + bytes.length || (part.done !== true && bytes.length === 0)
            || (version !== undefined && version !== part.version)) {
            throw new Error('This file is no longer available')
          }
          expectedOffset = part.nextOffset
          onProgress?.(expectedOffset, part.size ?? expectedOffset)
          if (part.done === true) {
            yield { ...part, data: bytes }
            return
          }
          // If a non-final chunk returned fewer bytes than chunkStep, discard prefetched
          // chunks whose offsets no longer align and finish sequentially from expectedOffset.
          if (bytes.length !== chunkStep) {
            while (queue.length > 0) queue.shift().abort()
            yield { ...part, data: bytes }
            fellBackToSequential = true
            break
          }
          enqueue()
          yield { ...part, data: bytes }
        }
      } finally {
        while (queue.length > 0) queue.shift().abort()
      }
      if (!fellBackToSequential) {
        throw new Error('This file is no longer available')
      }
    }

    for (;;) {
      const { part, bytes } = await fetchChunk(expectedOffset, version)
      if (part.nextOffset !== expectedOffset + bytes.length || (part.done !== true && bytes.length === 0)
        || (version !== undefined && version !== part.version)) {
        throw new Error('This file is no longer available')
      }
      expectedOffset = part.nextOffset
      onProgress?.(expectedOffset, part.size ?? expectedOffset)
      yield { ...part, data: bytes }
      if (part.done === true) return
    }
  } finally {
    internalAbort.abort()
    signal?.removeEventListener?.('abort', onCallerAbort)
  }
}
