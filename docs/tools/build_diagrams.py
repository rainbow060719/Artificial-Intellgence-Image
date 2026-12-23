# -*- coding: utf-8 -*-
"""
生成课程设计报告用的三张示意图：
  docs/images/fig-architecture.png  功能框图
  docs/images/fig-main-flow.png     主流程图
  docs/images/fig-er.png            数据库 ER 图

运行（系统 Python + matplotlib 即可）：
  python docs/tools/build_diagrams.py
"""
import os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch, Polygon, Rectangle
from matplotlib.lines import Line2D

plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DengXian"]
plt.rcParams["axes.unicode_minus"] = False

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "docs", "images")
os.makedirs(OUT, exist_ok=True)

# 配色
BLUE = ("#E8F1FB", "#2F5597", "#1F3864")
GREEN = ("#E2F0D9", "#548235", "#375623")
ORANGE = ("#FCE4D6", "#C55A11", "#843C0C")
PURPLE = ("#EDE7F6", "#5B4BDB", "#3B2E8C")
GRAY = ("#F2F2F2", "#7F7F7F", "#404040")
RED = ("#FBE5E5", "#C00000", "#7F0000")
YELLOW = ("#FFF2CC", "#BF9000", "#7F6000")


def canvas(w, h, title, subtitle=""):
    fig, ax = plt.subplots(figsize=(w, h))
    ax.set_xlim(0, 100)
    ax.set_ylim(0, 100)
    ax.axis("off")
    fig.patch.set_facecolor("white")
    ax.text(50, 98.4, title, ha="center", va="top", fontsize=19, fontweight="bold", color="#1F3864")
    if subtitle:
        ax.text(50, 94.6, subtitle, ha="center", va="top", fontsize=9.5, color="#666666")
    return fig, ax


def box(ax, x, y, w, h, title, body=None, palette=BLUE, dashed=False, title_size=11.5, body_size=8.8,
        title_y=0.70, body_y=0.30, alpha=1.0):
    fc, ec, tc = palette
    patch = FancyBboxPatch(
        (x, y), w, h,
        boxstyle="round,pad=0.45,rounding_size=1.0",
        linewidth=1.6, edgecolor=ec, facecolor=fc, linestyle="--" if dashed else "-",
        alpha=alpha, zorder=2,
    )
    ax.add_patch(patch)
    if body:
        ax.text(x + w / 2, y + h * title_y, title, ha="center", va="center",
                fontsize=title_size, fontweight="bold", color=tc, zorder=3)
        ax.text(x + w / 2, y + h * body_y, body, ha="center", va="center",
                fontsize=body_size, color="#333333", linespacing=1.55, zorder=3)
    else:
        ax.text(x + w / 2, y + h / 2, title, ha="center", va="center",
                fontsize=title_size, fontweight="bold", color=tc, zorder=3)


def arrow(ax, p1, p2, color="#555555", lw=1.5, dashed=False, rad=0.0, label=None,
          label_pos=0.5, label_offset=(0, 1.2), fontsize=8.2):
    style = "-|>"
    arr = FancyArrowPatch(
        p1, p2, arrowstyle=style, mutation_scale=13, linewidth=lw, color=color,
        linestyle="--" if dashed else "-", zorder=1,
        connectionstyle=f"arc3,rad={rad}", shrinkA=2, shrinkB=2,
    )
    ax.add_patch(arr)
    if label:
        lx = p1[0] + (p2[0] - p1[0]) * label_pos + label_offset[0]
        ly = p1[1] + (p2[1] - p1[1]) * label_pos + label_offset[1]
        ax.text(lx, ly, label, ha="center", va="center", fontsize=fontsize, color="#555555",
                bbox=dict(boxstyle="round,pad=0.2", facecolor="white", edgecolor="none", alpha=0.85), zorder=4)


def diamond(ax, cx, cy, w, h, text, palette=YELLOW, fontsize=10):
    fc, ec, tc = palette
    pts = [(cx, cy + h / 2), (cx + w / 2, cy), (cx, cy - h / 2), (cx - w / 2, cy)]
    ax.add_patch(Polygon(pts, closed=True, facecolor=fc, edgecolor=ec, linewidth=1.6, zorder=2))
    ax.text(cx, cy, text, ha="center", va="center", fontsize=fontsize, fontweight="bold", color=tc, zorder=3, linespacing=1.4)


def poly_arrow(ax, points, color="#555555", lw=1.5, dashed=False):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    ax.plot(xs[:-1] + [xs[-1]], ys[:-1] + [ys[-1]], color=color, lw=lw,
            linestyle="--" if dashed else "-", zorder=1, solid_capstyle="round")
    arr = FancyArrowPatch(points[-2], points[-1], arrowstyle="-|>", mutation_scale=13,
                          linewidth=lw, color=color, linestyle="--" if dashed else "-", zorder=1)
    ax.add_patch(arr)


def legend(ax, y=3.0):
    handles = [
        Line2D([0], [0], color="#2F5597", lw=2, label="前端 / 用户"),
        Line2D([0], [0], color="#548235", lw=2, label="本地算法 / 已实现"),
        Line2D([0], [0], color="#C55A11", lw=2, label="外部模型服务"),
        Line2D([0], [0], color="#7F7F7F", lw=2, linestyle="--", label="规划 / 待集成"),
    ]
    ax.legend(handles=handles, loc="lower center", bbox_to_anchor=(0.5, 0.0), ncol=4,
              frameon=False, fontsize=8.5, handlelength=2.2, columnspacing=2.4)


# ------------------------------------------------------------------ 图 1 功能框图
def architecture():
    fig, ax = canvas(18.5, 10.8, "FaceFit 功能框图",
                     "浏览器本地 CV + Node 后端 + 多模态大模型；虚线框为其他模块负责的规划能力")
    headers = [(13, "用户与前端"), (39, "本地 CV / 算法"), (65, "后端服务"), (89, "模型与存储")]
    for x, text in headers:
        ax.text(x, 91.5, text, ha="center", va="center", fontsize=11, fontweight="bold", color="#595959")

    # 第 1 列
    box(ax, 2, 70, 22, 18, "浏览器 UI",
        "上传 / 摄像头 · 关键点叠加\n脸型评分 · 推荐卡片\n效果图轮询 · 历史查询", BLUE)
    ax.text(13, 68.4, "fetch /api/*（JSON，≤20MB）", ha="center", va="center", fontsize=7.8, color="#2F5597")
    box(ax, 2, 50, 22, 14, "摄像头 / 移动端",
        "拍照入口 · 响应式布局\n（前端模块）", BLUE)
    box(ax, 2, 30, 22, 14, "隐私边界",
        "原图只在浏览器与本服务内处理\n不写入访问日志", GREEN)
    box(ax, 2, 10, 22, 14, "运行方式",
        "npm start · http://localhost:5173\n零依赖 · Node ≥ 22.5", GRAY)

    # 第 2 列
    box(ax, 28, 80, 22, 10, "MediaPipe FaceLandmarker",
        "478 关键点 · 本地 WASM", GREEN, title_size=10.5)
    box(ax, 28, 59, 22, 15, "shared/faceShape.js",
        "几何指标 · 6 类脸型\n协调度评分 · 逐项可解释", GREEN)
    box(ax, 28, 41, 22, 12, "public/enhance.js（规划）",
        "去噪 · CLAHE · Gamma\n锐化 · 人脸对齐", GRAY, dashed=True, title_size=10.2)
    box(ax, 28, 23, 22, 12, "public/segment.js（规划）",
        "selfie_multiclass 掩膜\n头发 / 面部区域", GRAY, dashed=True, title_size=10.2)
    box(ax, 28, 7, 22, 10, "阈值校准（规划）",
        "50–100 张标注样本\n批量导出指标后重拟合", GRAY, dashed=True, title_size=10.2, body_size=7.8)

    # 第 3 列
    box(ax, 54, 83, 22, 8, "HTTP Router",
        "静态文件 · /api/* · 口令校验", ORANGE, title_size=10.5, body_size=8.2, title_y=0.66, body_y=0.28)
    box(ax, 54, 69, 22, 9, "/api/analyze",
        "指标校验 → LLM → 落库", ORANGE, title_size=10.5, title_y=0.66, body_y=0.28)
    box(ax, 54, 55, 22, 9, "/api/generate",
        "串行队列 · 超时 / 重试", ORANGE, title_size=10.5, title_y=0.66, body_y=0.28)
    box(ax, 54, 41, 22, 9, "/api/history",
        "筛选 · 分页 · 详情", ORANGE, title_size=10.5, title_y=0.66, body_y=0.28)
    box(ax, 54, 26, 22, 9, "store.js",
        "SQLite 优先 / JSON 降级", GRAY, title_size=10.5, title_y=0.66, body_y=0.28)
    box(ax, 54, 9, 22, 11, "tests/api.test.mjs",
        "20 条接口测试\nMock 硅基流动 API", GREEN, title_size=10.2, body_size=8.2)

    # 第 4 列
    box(ax, 80, 78, 18, 13, "Chat Completions",
        "Qwen3-VL-32B / 8B\n可替换为免费模型", RED, title_size=10.2, body_size=8.0)
    box(ax, 80, 59, 18, 13, "Images Generations",
        "Qwen-Image-Edit-2509\n¥0.30 / 张", RED, title_size=10.2, body_size=8.0)
    box(ax, 80, 34, 18, 17, "持久化",
        "data/facefit.db\nanalyses · generations\nuploads/<taskId>.jpg", GRAY, title_size=10.2, body_size=7.8)
    box(ax, 80, 10, 18, 16, "配置 / 部署",
        ".env\nSF_API_KEY\nACCESS_CODE\nPORT", GRAY, title_size=10.2, body_size=7.8)

    # 关键箭头
    arrow(ax, (24, 82), (28, 84), color="#2F5597", label="关键点", label_offset=(0, 1.4))
    arrow(ax, (39, 80), (39, 74), color="#548235", label="478 点", label_offset=(4.0, 0))
    arrow(ax, (50, 67), (54, 73), color="#548235", label="指标/评分", label_offset=(0, 1.6))
    arrow(ax, (76, 73), (80, 84), color="#C55A11", rad=-0.12, label="chat/completions", label_offset=(2, 1.5), fontsize=7.8)
    arrow(ax, (76, 59), (80, 65), color="#C55A11", rad=-0.08, label="images/generations", label_offset=(2, 1.6), fontsize=7.8)

    # store.js 调用总线
    ax.plot([52, 52], [45, 73], color="#7F7F7F", lw=1.3, zorder=1)
    for yy in (73, 59, 45):
        ax.plot([52, 54], [yy, yy], color="#7F7F7F", lw=1.3, zorder=1)
    poly_arrow(ax, [(52, 45), (52, 30), (54, 30)], color="#7F7F7F", lw=1.3)
    ax.text(50.5, 37, "读写", ha="center", va="center", fontsize=7.6, color="#666666", rotation=90)

    arrow(ax, (76, 30), (80, 42), color="#7F7F7F", rad=-0.15, label="SQL / 文件", label_offset=(2, 1.6), fontsize=7.8)
    arrow(ax, (89, 59), (89, 51), color="#C55A11", label="下载", label_offset=(3.4, 0), fontsize=7.8)

    # 规划模块的说明
    ax.text(50, 35, "待集成", ha="center", va="center", fontsize=8, color="#7F7F7F", rotation=90)
    ax.text(50, 17, "待校准", ha="center", va="center", fontsize=8, color="#7F7F7F", rotation=90)

    legend(ax, y=2.0)
    fig.savefig(os.path.join(OUT, "fig-architecture.png"), dpi=200, bbox_inches="tight", facecolor="white")
    plt.close(fig)


# ------------------------------------------------------------------ 图 2 主流程图
def main_flow():
    fig, ax = canvas(18.5, 10.0, "FaceFit 主流程图",
                     "四阶段流水线：本地分析 → 大模型推荐 → 效果图生成 → 展示与历史")
    stages = [
        (2, "① 采集与本地分析", BLUE,
         "上传照片 / 摄像头拍照\n前端缩放到 ≤1024px\nMediaPipe 478 关键点\n几何指标 → 6 类脸型 → 评分"),
        (26.5, "② 大模型推荐", ORANGE,
         "POST /api/analyze\n口令 + 指标合法性校验\nQwen3-VL 交叉校验 + JSON 推荐\n失败 → 本地规则兜底"),
        (51, "③ 效果图生成", RED,
         "POST /api/generate → 202\n串行队列 + 最小间隔\nQwen-Image-Edit 保留本人脸\n超时 / 失败 → failed + 重试"),
        (75.5, "④ 展示与历史", GREEN,
         "轮询 /api/generate/:id\n进度条 → 展示 / 下载\nGET /api/history 筛选分页\nanalyses / generations 落库"),
    ]
    for x, head, palette, body in stages:
        fc, ec, tc = palette
        ax.add_patch(FancyBboxPatch((x, 82), 21, 7, boxstyle="round,pad=0.35,rounding_size=0.8",
                                    linewidth=1.4, edgecolor=ec, facecolor=fc, zorder=2))
        ax.text(x + 10.5, 85.5, head, ha="center", va="center", fontsize=11.5, fontweight="bold", color=tc, zorder=3)
        box(ax, x, 50, 21, 25, "", body, palette, title_size=1, body_size=9.0, body_y=0.5)

    for i in range(3):
        x1 = stages[i][0] + 21
        x2 = stages[i + 1][0]
        arrow(ax, (x1 + 0.2, 62.5), (x2 - 0.2, 62.5), color="#555555", lw=1.8,
              label=["指标/评分", "推荐结果", "发型参数"][i], label_offset=(0, 1.8), fontsize=8.4)

    errors = [
        (2, "未检测到人脸 / 关键点不足\n→ 提示换一张正面清晰照片"),
        (26.5, "口令 401 / 指标 422\n→ 输入口令或提示重拍"),
        (51, "图像编辑超时 / 失败\n→ failed + 前端重试按钮"),
        (75.5, "历史为空 / 查询参数非法\n→ 空状态 / 400 INVALID_QUERY"),
    ]
    for x, text in errors:
        box(ax, x, 26, 21, 13, "异常分支", text, RED, dashed=True, title_size=10, body_size=8.2)
        arrow(ax, (x + 10.5, 50), (x + 10.5, 39), color="#C00000", dashed=True, label="异常", label_offset=(3.2, 0), fontsize=7.6)

    # 底部说明条
    box(ax, 2, 7, 94.5, 11, "数据与隐私",
        "分析记录写 analyses；生成任务写 generations；效果图写 uploads/<taskId>.jpg。"
        "原图只用于本次分析/生成，不写入访问日志；.env 与 API Key 不进入仓库。",
        GRAY, title_size=10, body_size=8.4, title_y=0.74, body_y=0.30)

    ax.text(50, 2.0, "详细分支（未检测到人脸、口令错误、生成超时、LLM 兜底）见 docs/diagrams/main-flow.mmd",
            ha="center", va="center", fontsize=8, color="#777777")
    fig.savefig(os.path.join(OUT, "fig-main-flow.png"), dpi=200, bbox_inches="tight", facecolor="white")
    plt.close(fig)


# ------------------------------------------------------------------ 图 3 ER 图
def er_diagram():
    fig, ax = canvas(15.2, 10.0, "数据库表结构（ER 图）",
                     "SQLite：data/facefit.db；无 node:sqlite 时降级为 data/facefit.json")

    def table(x, y, w, h, title, subtitle, rows, palette=BLUE):
        fc, ec, tc = palette
        ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.35,rounding_size=0.7",
                                    linewidth=1.8, edgecolor=ec, facecolor="white", zorder=2))
        ax.add_patch(FancyBboxPatch((x, y + h - 7), w, 7, boxstyle="round,pad=0.35,rounding_size=0.7",
                                    linewidth=1.8, edgecolor=ec, facecolor=fc, zorder=3))
        ax.text(x + 1.2, y + h - 2.4, title, ha="left", va="center", fontsize=11.5, fontweight="bold", color=tc, zorder=4)
        ax.text(x + 1.2, y + h - 5.1, subtitle, ha="left", va="center", fontsize=7.8, color="#666666", zorder=4)
        row_h = (h - 8.0) / len(rows)
        for i, (name, typ, key, note) in enumerate(rows):
            ry = y + h - 8.0 - (i + 0.5) * row_h
            if i % 2 == 0:
                ax.add_patch(Rectangle((x + 0.35, ry - row_h / 2), w - 0.7, row_h, facecolor="#FAFAFA",
                                       edgecolor="none", zorder=3))
            ax.text(x + 1.0, ry, name, ha="left", va="center", fontsize=8.0, family="monospace",
                    fontweight="bold" if key else "normal", color="#222222", zorder=4)
            ax.text(x + 13.2, ry, typ, ha="left", va="center", fontsize=7.5, family="monospace",
                    color="#555555", zorder=4)
            if key:
                ax.text(x + 20.2, ry, key, ha="center", va="center", fontsize=7.0,
                        color="#FFFFFF" if key == "PK" else "#7F6000",
                        bbox=dict(boxstyle="round,pad=0.22", facecolor="#2F5597" if key == "PK" else "#FFF2CC",
                                  edgecolor="none"), zorder=5)
            if note:
                ax.text(x + w - 1.0, ry, note, ha="right", va="center", fontsize=6.8, color="#777777", zorder=4)

    analyses_rows = [
        ("id", "TEXT", "PK", ""),
        ("created_at", "INTEGER", "", "毫秒时间戳"),
        ("face_type", "TEXT", "", "oval/round/..."),
        ("confidence", "REAL", "", "0–100"),
        ("total_score", "INTEGER", "", "0–100"),
        ("metrics_json", "TEXT", "", "几何指标"),
        ("shape_json", "TEXT", "", "分类结果"),
        ("score_json", "TEXT", "", "评分明细"),
        ("recommend_json", "TEXT", "", "LLM 推荐"),
        ("recommend_src", "TEXT", "", "llm / fallback"),
    ]
    generations_rows = [
        ("id", "TEXT", "PK", ""),
        ("analysis_id", "TEXT", "FK", ""),
        ("created_at", "INTEGER", "", "毫秒时间戳"),
        ("hairstyle_name", "TEXT", "", "发型名称"),
        ("hairstyle_prompt", "TEXT", "", "生成提示词"),
        ("status", "TEXT", "", "queued/running/..."),
        ("model", "TEXT", "", "编辑模型 ID"),
        ("image_path", "TEXT", "", "/uploads/*.jpg"),
        ("note", "TEXT", "", "备注"),
        ("error", "TEXT", "", "失败原因"),
    ]
    table(2, 27, 43, 60, "analyses", "一次脸型分析：指标、分类、评分、推荐", analyses_rows, BLUE)
    table(55, 27, 43, 60, "generations", "一次效果图任务：状态、模型、图片、错误", generations_rows, ORANGE)

    # 关系线
    ax.plot([45, 50, 50, 55], [58, 58, 72.2, 72.2], color="#C55A11", lw=2.0, zorder=1)
    ax.text(50, 74.0, "1 : N", ha="center", va="bottom", fontsize=10, fontweight="bold", color="#C55A11",
            bbox=dict(boxstyle="round,pad=0.18", facecolor="white", edgecolor="none", alpha=0.9), zorder=5)
    ax.text(50, 25.0, "PK = 主键　FK = 外键；metrics/shape/score/recommend 以 JSON 文本存储，读取时解析",
            ha="center", va="center", fontsize=7.6, color="#777777")

    # 索引与约束
    box(ax, 2, 7, 96, 14, "索引与约束",
        "PRIMARY KEY (id)  ·  FOREIGN KEY (analysis_id) → analyses(id)  ·  "
        "idx_analyses_created_at  ·  idx_analyses_face_type  ·  idx_generations_created_at  ·  "
        "idx_generations_status  ·  idx_generations_analysis_id",
        GRAY, title_size=9.5, body_size=7.6, title_y=0.74, body_y=0.34)
    ax.text(50, 2.6, "历史查询：/api/history?kind=all|analyses|generations&faceType=&status=&source=&since=&until=&q=&limit=&offset=&order=&detail=",
            ha="center", va="center", fontsize=7.4, color="#666666")
    fig.savefig(os.path.join(OUT, "fig-er.png"), dpi=200, bbox_inches="tight", facecolor="white")
    plt.close(fig)


if __name__ == "__main__":
    architecture()
    main_flow()
    er_diagram()
    print("saved to", OUT)
