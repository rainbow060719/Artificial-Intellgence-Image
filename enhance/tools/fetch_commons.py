# -*- coding: utf-8 -*-
"""从 Wikimedia Commons 抓一批可自由使用的真人肖像，用于增强稳定性实验。

只保留公有领域 / CC0 / CC-BY 系列许可的图，并把作者与许可证写进 credits.json，
报告里的"数据来源"一节直接引用它。图片下载到 --out 目录，交由 import_photos.py
做二次筛选（检不出脸的会被跳过）。

用法：
    python tools/fetch_commons.py --out _photos_commons --want 40
"""
import argparse
import html
import json
import os
import re
import urllib.parse
import urllib.request

API = "https://commons.wikimedia.org/w/api.php"
CATS = [
    "Category:Portrait photographs of men",
    "Category:Portrait photographs of women",
    "Category:Portrait photographs",
]
OK_LICENSE = re.compile(
    r"^(CC0|Public domain|PD|CC BY(?:-SA)? ?[0-9.]*|CC-BY(?:-SA)? ?[0-9.]*)$", re.I
)


def api(params):
    q = urllib.parse.urlencode(dict(params, format="json"))
    req = urllib.request.Request(API + "?" + q, headers={"User-Agent": "face-enhance-eval/1.0"})
    with urllib.request.urlopen(req, timeout=40) as r:
        return json.loads(r.read().decode("utf-8"))


def strip_html(s):
    s = re.sub(r"<[^>]+>", "", s or "")
    return html.unescape(re.sub(r"\s+", " ", s)).strip()


def collect(cat, limit=50):
    out, cont = [], None
    while len(out) < limit:
        p = {
            "action": "query",
            "generator": "categorymembers",
            "gcmtitle": cat,
            "gcmtype": "file",
            "gcmlimit": 50,
            "prop": "imageinfo",
            "iiprop": "url|size|mime|extmetadata",
            "iiurlwidth": 900,
        }
        if cont:
            p["gcmcontinue"] = cont
        try:
            j = api(p)
        except Exception as e:  # noqa: BLE001
            print("  ! 分类请求失败", cat, e)
            break
        pages = (j.get("query") or {}).get("pages") or {}
        for pg in pages.values():
            ii = (pg.get("imageinfo") or [{}])[0]
            if ii.get("mime") != "image/jpeg":
                continue
            meta = ii.get("extmetadata") or {}
            lic = strip_html((meta.get("LicenseShortName") or {}).get("value", ""))
            if not OK_LICENSE.match(lic):
                continue
            artist = strip_html((meta.get("Artist") or {}).get("value", "")) or "未知"
            out.append(
                {
                    "title": pg.get("title", ""),
                    "url": ii.get("thumburl") or ii.get("url"),
                    "page": ii.get("descriptionurl", ""),
                    "license": lic,
                    "artist": artist[:80],
                    "w": ii.get("thumbwidth") or ii.get("width"),
                    "h": ii.get("thumbheight") or ii.get("height"),
                }
            )
            if len(out) >= limit:
                break
        cont = (j.get("continue") or {}).get("gcmcontinue")
        if not cont:
            break
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="_photos_commons")
    ap.add_argument("--want", type=int, default=40)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    cands, seen = [], set()
    for cat in CATS:
        for it in collect(cat, limit=30):
            if it["title"] in seen or not it["url"]:
                continue
            # 只要竖构图、面孔占比够大的候选，横图多是合影
            if it["w"] and it["h"] and it["w"] > it["h"] * 0.95:
                continue
            seen.add(it["title"])
            cands.append(it)
        print(f"{cat}: 累计 {len(cands)} 个候选")

    credits, n = [], 0
    for it in cands:
        if n >= args.want:
            break
        n += 1
        fn = "cm_%02d.jpg" % n
        try:
            req = urllib.request.Request(it["url"], headers={"User-Agent": "face-enhance-eval/1.0"})
            with urllib.request.urlopen(req, timeout=40) as r:
                data = r.read()
            if len(data) < 20000:
                n -= 1
                continue
            with open(os.path.join(args.out, fn), "wb") as fh:
                fh.write(data)
            credits.append({**it, "file": fn, "bytes": len(data)})
        except Exception as e:  # noqa: BLE001
            n -= 1
            print("  ! 下载失败", it["title"], e)

    with open(os.path.join(args.out, "credits.json"), "w", encoding="utf-8") as fh:
        json.dump(credits, fh, ensure_ascii=False, indent=1)
    print(f"下载完成：{len(credits)} 张 -> {args.out}（归属见 credits.json）")


if __name__ == "__main__":
    main()
