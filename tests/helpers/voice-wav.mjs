export function wav({ rate = 16000, seconds = 0.2, amplitude = 0.2 } = {}) {
  const bytes = Buffer.alloc(44 + Math.floor(rate * seconds) * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  for (let offset = 44; offset < bytes.length; offset += 2)
    bytes.writeInt16LE(amplitude * 32767 * Math.sin(offset), offset);
  return bytes;
}
