# -*- coding: utf-8 -*-
"""把 testset 的原图与增强图拼成「左原图 / 右增强」对比图，供前端与报告直接引用。

用法：node tools/dump_enhanced.mjs && python tools/make_pairs.py
输出：results/pairs/face_XX.jpg（每张 2 联，中间 6 px 白缝，顶部留标签条）
"""
import gzip
import json
import os
import zlib

import numpy as np
from PIL import Image, ImageDraw

SET = "enhance/testset"
OUT = "enhance/results/pairs"


def load(path, w, h):
    buf = open(path, "rb").read()
    try:
        raw = zlib.decompress(buf)
    except zlib.error:
        raw = gzip.decompress(buf)
    return np.frombuffer(raw, np.uint8).reshape(h, w, 4)[:, :, :3].copy()


def main():
    os.makedirs(OUT, exist_ok=True)
    cases = json.load(open(SET + "/cases.json", encoding="utf-8"))["cases"]
    meta = {r["id"]: r for r in json.load(open("enhance/results/enh_meta_testset.json", encoding="utf-8"))}
    for c in cases:
        a = Image.fromarray(load(f"{SET}/raw/{c['id']}.rgba.z", c["width"], c["height"]))
        m = meta[c["id"]]
        b = Image.fromarray(load(f"{SET}/enh/{c['id']}.rgba.z", m["width"], m["height"])).resize(a.size, Image.LANCZOS)
        H = a.height
        canvas = Image.new("RGB", (a.width * 2 + 6, H + 34), (255, 255, 255))
        canvas.paste(a, (0, 34))
        canvas.paste(b, (a.width + 6, 34))
        d = ImageDraw.Draw(canvas)
        d.text((8, 10), f"{c['id']}  original", fill=(20, 20, 20))
        d.text((a.width + 14, 10), f"enhanced  (gamma {m['gamma']:.2f}, {m['ms']} ms)", fill=(20, 20, 20))
        canvas.save(os.path.join(OUT, c["id"] + ".jpg"), quality=88)
        print(c["id"], "->", os.path.join(OUT, c["id"] + ".jpg"))


if __name__ == "__main__":
    main()
