# -*- coding: utf-8 -*-
"""把用户提供的真人照片与其增强结果拼成「左原图 / 右增强」对比图。

用法：EVAL_SET=testset_photo node enhance/tools/dump_enhanced.mjs
      python enhance/tools/make_pairs_photo.py
输入：testset_photo/cases.json（source 为原始文件名）、testset_photo/enh/*.rgba.z
输出：results/pairs/photo_XX.jpg（每张 2 联，中间 6 px 白缝，顶部留标签条）
"""
import gzip
import json
import os
import zlib

import numpy as np
from PIL import Image, ImageDraw

SET = "enhance/testset_photo"
SRC = "E:/桌面/人脸"          # 原始照片目录（可 --src 覆盖）
OUT = "enhance/results/pairs"


def load(path, w, h):
    buf = open(path, "rb").read()
    try:
        raw = zlib.decompress(buf)
    except zlib.error:
        raw = gzip.decompress(buf)
    return np.frombuffer(raw, np.uint8).reshape(h, w, 4)[:, :, :3].copy()


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=SRC)
    args = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    cases = json.load(open(SET + "/cases.json", encoding="utf-8"))["cases"]
    meta = json.load(open("enhance/results/enh_meta_testset_photo.json", encoding="utf-8"))
    metas = {m["id"]: m for m in meta}
    made = 0
    for c in cases:
        m = metas.get(c["id"])
        if m is None:
            continue
        a = load(SET + "/raw/" + c["id"] + ".rgba.z", c["width"], c["height"])
        a = Image.fromarray(a).resize((m["width"], m["height"]), Image.LANCZOS)
        b = load(SET + "/enh/" + c["id"] + ".rgba.z", m["width"], m["height"])
        b = Image.fromarray(b)
        bar = 30
        canvas = Image.new("RGB", (a.width + b.width + 6, a.height + bar), (250, 250, 250))
        canvas.paste(a, (0, bar))
        canvas.paste(b, (a.width + 6, bar))
        d = ImageDraw.Draw(canvas)
        d.rectangle([0, 0, canvas.width, bar], fill=(255, 255, 255))
        d.text((8, 8), "original", fill=(20, 20, 20))
        d.text((a.width + 14, 8),
               "enhanced (gamma %.2f, %.0f ms)" % (m.get("gamma", 1.0), m.get("ms", 0)),
               fill=(20, 20, 20))
        path = os.path.join(OUT, c["id"] + ".jpg")
        canvas.save(path, quality=88, optimize=True)
        made += 1
    print("pairs:", made)


if __name__ == "__main__":
    main()
