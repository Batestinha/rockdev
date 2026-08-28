import { readFile, writeFile } from "node:fs/promises";

const target = process.argv[2];
if (!target || !target.startsWith("/opt/conda/envs/pdal/lib/python3.14/site-packages/")) {
  throw new Error("expected the installed rio-rgbify module path");
}

const replacements = [
  [
    '    profile["affine"] = dst_transform',
    '    profile["transform"] = dst_transform',
  ],
  [
    '    toaffine = transform.from_bounds(*bounds + [512, 512])\n\n' +
      '    out = np.empty((512, 512), dtype=src.meta["dtype"])',
    '    toaffine = transform.from_bounds(*bounds + [256, 256])\n\n' +
      '    out = np.empty((256, 256), dtype=src.meta["dtype"])',
  ],
  [
    '    w, s, e, n = transform_bounds(*[src_crs, "epsg:4326"] + bbox, densify_pts=0)',
    '    w, s, e, n = transform_bounds(*[src_crs, "epsg:4326"] + bbox, densify_pts=21)',
  ],
  [
    '                "height": 512,\n                "width": 512,',
    '                "height": 256,\n                "width": 256,',
  ],
  [
    '            bbox = list(src.bounds)\n            src_crs = src.crs',
    '            bbox = list(src.bounds)\n' +
      '            src_crs = src.crs\n' +
      '            geographic_bbox = transform_bounds(\n' +
      '                src_crs, "epsg:4326", *bbox, densify_pts=21\n' +
      '            )',
  ],
  [
    '        cur.execute("INSERT INTO metadata " "(name, value) " "VALUES (\'version\', \'1\');")',
    '        cur.execute("INSERT INTO metadata " "(name, value) " "VALUES (\'version\', \'1\');")\n' +
      '        cur.execute(\n' +
      '            "INSERT INTO metadata (name, value) VALUES (\'bounds\', ?);",\n' +
      '            (",".join(str(value) for value in geographic_bbox),),\n' +
      '        )\n' +
      '        cur.execute(\n' +
      '            "INSERT INTO metadata (name, value) VALUES (\'minzoom\', ?);",\n' +
      '            (str(self.min_z),),\n' +
      '        )\n' +
      '        cur.execute(\n' +
      '            "INSERT INTO metadata (name, value) VALUES (\'maxzoom\', ?);",\n' +
      '            (str(self.max_z),),\n' +
      '        )',
  ],
];

let source = await readFile(target, "utf8");
for (const [before, after] of replacements) {
  if (source.split(before).length !== 2) throw new Error("rio-rgbify source did not match patch");
  source = source.replace(before, after);
}
await writeFile(target, source, "utf8");
