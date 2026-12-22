export function readBoundedRegularFile(filePath: string, options?: { allowedRoots?: string[]; maxBytes?: number; encoding?: BufferEncoding }):
  { path: string; buffer: Buffer; text: string; size: number };
