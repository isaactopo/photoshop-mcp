/**
 * Turns a 3D .cube LUT into the ICC device-link profile that Photoshop renders a Color Lookup with.
 * Its dialog builds that profile when a person loads the file. A script has to send it, or the layer does nothing.
 */
export function cubeToProfile(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const header = (key) => lines.find((l) => l.toUpperCase().startsWith(key))?.split(/\s+/).slice(1).map(Number);
  const [n] = header("LUT_3D_SIZE") ?? [];
  const rows = lines.filter((l) => /^[-+.\d]/.test(l)).map((l) => l.split(/\s+/).map(Number));
  if (!(n >= 2 && n <= 255) || rows.length !== n ** 3 || !rows.every((r) => r.length === 3 && r.every(Number.isFinite))) throw new Error("This is not a valid 3D .cube LUT (1D LUTs are not supported)");
  if ((header("DOMAIN_MIN") ?? [0]).some((v) => v !== 0) || (header("DOMAIN_MAX") ?? [1]).some((v) => v !== 1)) throw new Error("Only .cube LUTs with the standard 0 to 1 domain are supported");

  // In .cube files red changes fastest, in ICC tables blue does.
  const table = [];
  for (let r = 0; r < n; r++) for (let g = 0; g < n; g++) for (let b = 0; b < n; b++)
    for (const v of rows[r + g * n + b * n * n]) table.push(Math.round(Math.min(1, Math.max(0, v)) * 65535));
  const ramps = [0, 65535, 0, 65535, 0, 65535];
  const values = [...ramps, table, ...ramps].flat();
  const lut = Buffer.alloc(52 + values.length * 2);
  lut.write("mft2", 0, "latin1");
  lut.set([3, 3, n], 8);
  for (const i of [0, 4, 8]) lut.writeInt32BE(65536, 12 + i * 4); // identity matrix
  lut.writeUInt16BE(2, 48);
  lut.writeUInt16BE(2, 50);
  values.forEach((v, i) => lut.writeUInt16BE(v, 52 + i * 2));

  const desc = Buffer.alloc(96);
  desc.write("desc", 0, "latin1");
  desc.writeUInt32BE(4, 8);
  desc.write("LUT", 12, "latin1");
  const tags = [["desc", desc], ["cprt", Buffer.from("text\0\0\0\0None\0\0\0\0", "latin1")], ["pseq", Buffer.from("pseq\0\0\0\0\0\0\0\0", "latin1")], ["A2B0", lut]];
  const index = Buffer.alloc(4 + tags.length * 12);
  index.writeUInt32BE(tags.length, 0);
  let at = 128 + index.length;
  tags.forEach(([name, data], i) => {
    index.write(name, 4 + i * 12, "latin1");
    index.writeUInt32BE(at, 8 + i * 12);
    index.writeUInt32BE(data.length, 12 + i * 12);
    at += data.length; // every tag length is a multiple of 4, or it is the last one
  });
  const head = Buffer.alloc(128);
  head.writeUInt32BE(at, 0);
  head.writeUInt32BE(0x02100000, 8);
  head.write("linkRGB RGB ", 12, "latin1");
  [2024, 1, 1].forEach((v, i) => head.writeUInt16BE(v, 24 + i * 2));
  head.write("acsp", 36, "latin1");
  [0xf6d6, 0x10000, 0xd32d].forEach((v, i) => head.writeInt32BE(v, 68 + i * 4)); // D50
  return Buffer.concat([head, index, ...tags.map(([, data]) => data)]);
}
