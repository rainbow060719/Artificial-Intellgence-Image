# -*- coding: utf-8 -*-
"""
把 docs/report/FaceFit-课程设计报告.md 渲染成 Word 报告。

运行（DSH 自带 Python，含 python-docx）：
  <bundled python> docs/tools/build_report.py

说明：
- 只解析本项目报告用到的 Markdown 子集：标题、段落、列表、表格、代码块、引用、图片、图/表题注。
- 封面由脚本生成；正文从 `<!-- body -->` 之后开始。
- 目录是静态章节级目录，页码由本脚本写入；增删章节后需重新生成并按需调整 add_toc() 的页码。
"""
import os
import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = Path(__file__).resolve().parents[2]
REPORT_DIR = ROOT / "docs" / "report"
MD_PATH = REPORT_DIR / "FaceFit-课程设计报告.md"
OUT_PATH = REPORT_DIR / "FaceFit-课程设计报告.docx"

FONT_SONG = "宋体"
FONT_HEI = "微软雅黑"
FONT_MONO = "Consolas"
COLOR_DARK = RGBColor(0x1F, 0x38, 0x64)
COLOR_BLUE = RGBColor(0x2F, 0x55, 0x97)
COLOR_GRAY = RGBColor(0x66, 0x66, 0x66)


def set_run_font(run, name=FONT_SONG, size=12, bold=None, color=None):
    run.font.name = name
    run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color is not None:
        run.font.color.rgb = color
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)
    rfonts.set(qn("w:eastAsia"), name)


def set_code_font(run, size=8.5):
    """代码块：拉丁字符用 Consolas，中文注释用宋体，避免中文缺字。"""
    run.font.name = FONT_MONO
    run.font.size = Pt(size)
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), FONT_MONO)
    rfonts.set(qn("w:hAnsi"), FONT_MONO)
    rfonts.set(qn("w:eastAsia"), FONT_SONG)


def shade(paragraph_or_cell, color):
    el = paragraph_or_cell._element
    ppr = el.get_or_add_pPr() if hasattr(el, "get_or_add_pPr") else None
    if ppr is None:
        tcpr = el.get_or_add_tcPr()
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:color"), "auto")
        shd.set(qn("w:fill"), color)
        tcpr.append(shd)
    else:
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:color"), "auto")
        shd.set(qn("w:fill"), color)
        ppr.append(shd)


def set_cell_shading(cell, color):
    tcpr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), color)
    tcpr.append(shd)


def set_cell_text(cell, text, bold=False, size=9, color=None, align=WD_ALIGN_PARAGRAPH.LEFT):
    cell.text = ""
    p = cell.paragraphs[0]
    p.alignment = align
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.line_spacing = 1.0
    run = p.add_run(text)
    run.font.name = FONT_SONG
    run.font.size = Pt(size)
    run.bold = bold
    if color is not None:
        run.font.color.rgb = color
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:ascii"), FONT_SONG)
    rfonts.set(qn("w:hAnsi"), FONT_SONG)
    rfonts.set(qn("w:eastAsia"), FONT_SONG)


def set_table_borders(table):
    tbl = table._tbl
    tblpr = tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), "4")
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), "BFBFBF")
        borders.append(el)
    tblpr.append(borders)


def add_page_number_footer(section):
    footer = section.footer
    footer.is_linked_to_previous = False
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    run = p.add_run("第 ")
    set_run_font(run, FONT_SONG, 9, color=COLOR_GRAY)
    run2 = p.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run2._r.append(fld_begin)
    run2._r.append(instr)
    run2._r.append(fld_end)
    run3 = p.add_run(" 页")
    set_run_font(run3, FONT_SONG, 9, color=COLOR_GRAY)


def add_header(section, text):
    header = section.header
    header.is_linked_to_previous = False
    p = header.paragraphs[0]
    p.text = ""
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_after = Pt(0)
    run = p.add_run(text)
    set_run_font(run, FONT_SONG, 9, color=COLOR_GRAY)
    # 页眉下边线
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "4")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "BFBFBF")
    pbdr.append(bottom)
    ppr.append(pbdr)


def add_toc(doc):
    p = doc.add_paragraph()
    p.paragraph_format.page_break_before = True
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(8)
    run = p.add_run("目录")
    set_run_font(run, FONT_HEI, 16, bold=True, color=COLOR_DARK)
    entries = [
        ("摘要", 1),
        ("Abstract", 2),
        ("1 绪论", 4),
        ("2 需求分析", 8),
        ("3 系统总体设计", 10),
        ("4 详细设计", 14),
        ("5 系统实现", 23),
        ("6 系统测试", 26),
        ("7 成本测算与免费 API 方案", 29),
        ("8 总结与展望", 31),
        ("参考文献", 33),
        ("附录 A 接口摘要", 35),
        ("附录 B 测试用例摘要", 36),
        ("附录 C 分工与提交记录", 37),
        ("附录 D 待补充清单", 38),
    ]
    for title, page in entries:
        p = doc.add_paragraph()
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.line_spacing = 1.5
        p.paragraph_format.space_after = Pt(2)
        p.paragraph_format.tab_stops.add_tab_stop(
            Cm(15.0), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS
        )
        run = p.add_run(title)
        set_run_font(run, FONT_SONG, 12)
        run = p.add_run("\t")
        set_run_font(run, FONT_SONG, 12)
        run = p.add_run(str(page))
        set_run_font(run, FONT_SONG, 12)
    note = doc.add_paragraph()
    note.paragraph_format.first_line_indent = Pt(0)
    note.paragraph_format.space_before = Pt(10)
    run = note.add_run("（章节级目录；二级目录可在 Word 的“导航窗格”中查看）")
    set_run_font(run, FONT_SONG, 9, color=COLOR_GRAY)


def add_caption(doc, text):
    text = text.replace("`", "")
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(8)
    run = p.add_run(text)
    set_run_font(run, FONT_SONG, 10.5, color=COLOR_GRAY)


def add_note(doc, text):
    p = doc.add_paragraph()
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.left_indent = Cm(0.6)
    p.paragraph_format.space_before = Pt(2)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.3
    run = p.add_run(text.replace("`", ""))
    set_run_font(run, FONT_SONG, 10.5, color=COLOR_GRAY)
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "12")
    left.set(qn("w:space"), "6")
    left.set(qn("w:color"), "BFBFBF")
    pbdr.append(left)
    ppr.append(pbdr)


def add_code(doc, lines):
    p = doc.add_paragraph()
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.left_indent = Cm(0.4)
    p.paragraph_format.right_indent = Cm(0.4)
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.0
    p.paragraph_format.keep_together = True
    for i, line in enumerate(lines):
        if i:
            p.add_run().add_break()
        run = p.add_run(line if line else " ")
        set_code_font(run, 8.5)
    shade(p, "F2F2F2")
    # 代码块外框
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    for edge in ("top", "left", "bottom", "right"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), "4")
        el.set(qn("w:space"), "2")
        el.set(qn("w:color"), "D9D9D9")
        pbdr.append(el)
    ppr.append(pbdr)


def add_inline(paragraph, text):
    tokens = re.split(r"(\*\*.*?\*\*|`[^`]*`)", text)
    for token in tokens:
        if not token:
            continue
        if token.startswith("**") and token.endswith("**") and len(token) > 4:
            run = paragraph.add_run(token[2:-2])
            set_run_font(run, FONT_SONG, 12, bold=True)
        elif token.startswith("`") and token.endswith("`") and len(token) > 2:
            run = paragraph.add_run(token[1:-1])
            set_code_font(run, 9)
            run.font.color.rgb = RGBColor(0x8B, 0x1A, 0x1A)
        else:
            run = paragraph.add_run(token)
            set_run_font(run, FONT_SONG, 12)


def add_para(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.LEFT
    p.paragraph_format.first_line_indent = Pt(24)
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(0)
    add_inline(p, text)


def add_bullet(doc, text):
    p = doc.add_paragraph(style="List Bullet")
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.left_indent = Cm(0.74)
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(2)
    add_inline(p, text)


def add_numbered(doc, number, text):
    p = doc.add_paragraph()
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.left_indent = Cm(0.74)
    p.paragraph_format.first_line_indent = Cm(-0.74)
    p.paragraph_format.line_spacing = 1.5
    p.paragraph_format.space_after = Pt(2)
    run = p.add_run(f"{number}. ")
    set_run_font(run, FONT_SONG, 12)
    add_inline(p, text)


def add_table(doc, header, rows, caption=None):
    if caption:
        add_caption(doc, caption)
    cols = max(len(header), max((len(r) for r in rows), default=0))
    if cols == 0:
        return
    table = doc.add_table(rows=1, cols=cols)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    try:
        table.style = "Table Grid"
    except Exception:
        pass
    set_table_borders(table)
    width_ratios = {
        2: [0.30, 0.70],
        3: [0.20, 0.48, 0.32],
        4: [0.20, 0.40, 0.15, 0.25],
        5: [0.14, 0.28, 0.20, 0.19, 0.19],
    }.get(cols, [1.0 / cols] * cols)
    if cols == 5 and "主流程" in header:
        width_ratios = [0.12, 0.20, 0.18, 0.30, 0.20]
    for i in range(cols):
        table.columns[i].width = Cm(15.5 * width_ratios[i])
    hdr = table.rows[0]
    trpr = hdr._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    trpr.append(tbl_header)
    for i in range(cols):
        text = header[i] if i < len(header) else ""
        set_cell_text(hdr.cells[i], text, bold=True, size=8.8, color=RGBColor(0xFF, 0xFF, 0xFF))
        set_cell_shading(hdr.cells[i], "2F5597")
        hdr.cells[i].width = Cm(15.5 * width_ratios[i])
    hdr._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
    for ridx, row in enumerate(rows):
        cells = table.add_row().cells
        for i in range(cols):
            text = row[i] if i < len(row) else ""
            set_cell_text(cells[i], text, bold=False, size=8.5)
            if ridx % 2 == 1:
                set_cell_shading(cells[i], "F2F5FA")
            cells[i].width = Cm(15.5 * width_ratios[i])
        table.rows[-1]._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
def add_image(doc, src, alt):
    path = (REPORT_DIR / src).resolve()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(2)
    if path.exists():
        run = p.add_run()
        run.add_picture(str(path), width=Cm(16.0))
    else:
        run = p.add_run(f"[缺少图片：{src}]")
        set_run_font(run, FONT_SONG, 10.5, color=RGBColor(0xC0, 0x00, 0x00))


def parse_table(lines):
    rows = []
    for line in lines:
        s = line.strip()
        if not s.startswith("|"):
            continue
        if re.match(r"^\|?[\s:|-]+\|?$", s) and "-" in s:
            continue
        cells = [c.strip() for c in s.strip("|").split("|")]
        rows.append([re.sub(r"`([^`]*)`", r"\1", c).replace("**", "") for c in cells])
    if not rows:
        return [], []
    return rows[0], rows[1:]


def setup_styles(doc):
    normal = doc.styles["Normal"]
    normal.font.name = FONT_SONG
    normal.font.size = Pt(12)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), FONT_SONG)
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.first_line_indent = Pt(24)
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT

    for name, size, color, before, after in (
        ("Heading 1", 16, COLOR_DARK, 18, 10),
        ("Heading 2", 14, COLOR_BLUE, 14, 8),
        ("Heading 3", 12, RGBColor(0x33, 0x33, 0x33), 10, 6),
    ):
        st = doc.styles[name]
        st.font.name = FONT_HEI
        st.font.size = Pt(size)
        st.font.bold = True
        st.font.color.rgb = color
        st._element.rPr.rFonts.set(qn("w:eastAsia"), FONT_HEI)
        st.paragraph_format.first_line_indent = Pt(0)
        st.paragraph_format.line_spacing = 1.3
        st.paragraph_format.space_before = Pt(before)
        st.paragraph_format.space_after = Pt(after)
        st.paragraph_format.keep_with_next = True

    for name in ("List Bullet", "List Number"):
        st = doc.styles[name]
        st.font.name = FONT_SONG
        st.font.size = Pt(12)
        st._element.rPr.rFonts.set(qn("w:eastAsia"), FONT_SONG)


def setup_cover(doc):
    section = doc.sections[0]
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(3.0)
    section.right_margin = Cm(2.5)
    section.header.is_linked_to_previous = False
    section.footer.is_linked_to_previous = False

    for _ in range(2):
        doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    run = p.add_run("课程设计报告")
    set_run_font(run, FONT_HEI, 30, bold=True, color=COLOR_DARK)
    p.paragraph_format.space_after = Pt(18)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    run = p.add_run("基于多模态大模型的")
    set_run_font(run, FONT_HEI, 20, bold=True, color=COLOR_DARK)
    run.add_break()
    run = p.add_run("脸型分析与发型推荐系统")
    set_run_font(run, FONT_HEI, 20, bold=True, color=COLOR_DARK)
    p.paragraph_format.space_after = Pt(8)

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    run = p.add_run("FaceFit")
    set_run_font(run, FONT_HEI, 16, bold=False, color=COLOR_BLUE)
    p.paragraph_format.space_after = Pt(36)

    # 分隔线
    p = doc.add_paragraph()
    p.paragraph_format.first_line_indent = Pt(0)
    p.paragraph_format.space_after = Pt(24)
    ppr = p._p.get_or_add_pPr()
    pbdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "8")
    bottom.set(qn("w:space"), "1")
    bottom.set(qn("w:color"), "2F5597")
    pbdr.append(bottom)
    ppr.append(pbdr)

    info = [
        ("课程名称", "人工智能图像处理"),
        ("学院 / 专业", "________________________"),
        ("班级", "________________________"),
        ("姓名", "________________________"),
        ("学号", "________________________"),
        ("指导教师", "________________________"),
    ]
    table = doc.add_table(rows=0, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Cm(4.2)
    table.columns[1].width = Cm(8.5)
    for label, value in info:
        cells = table.add_row().cells
        cells[0].width = Cm(4.2)
        cells[1].width = Cm(8.5)
        p = cells[0].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.space_after = Pt(8)
        r1 = p.add_run(f"{label}：")
        set_run_font(r1, FONT_SONG, 14, bold=True, color=COLOR_DARK)
        p = cells[1].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.space_after = Pt(8)
        r2 = p.add_run(value)
        set_run_font(r2, FONT_SONG, 14, color=RGBColor(0x33, 0x33, 0x33))

    for _ in range(2):
        doc.add_paragraph()
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.first_line_indent = Pt(0)
    run = p.add_run("2026 年 12 月")
    set_run_font(run, FONT_SONG, 14, color=COLOR_GRAY)


def setup_body_section(doc):
    section = doc.add_section(WD_SECTION.NEW_PAGE)
    section.page_width = Cm(21.0)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.54)
    section.bottom_margin = Cm(2.54)
    section.left_margin = Cm(3.0)
    section.right_margin = Cm(2.5)
    add_header(section, "FaceFit 课程设计报告")
    add_page_number_footer(section)
    sectpr = section._sectPr
    pgnum = OxmlElement("w:pgNumType")
    pgnum.set(qn("w:start"), "1")
    sectpr.append(pgnum)


def build():
    if not MD_PATH.exists():
        raise SystemExit(f"找不到 Markdown：{MD_PATH}")
    lines = MD_PATH.read_text(encoding="utf-8").splitlines()

    doc = Document()
    doc.core_properties.title = "基于多模态大模型的脸型分析与发型推荐系统"
    doc.core_properties.author = "FaceFit 课程设计小组"
    doc.core_properties.subject = "人工智能图像处理课程设计报告"
    doc.core_properties.keywords = "脸型分析, MediaPipe, 多模态大模型, 图像编辑, Node.js, 接口测试"

    setup_styles(doc)
    setup_cover(doc)
    setup_body_section(doc)

    # 让 Word 打开时自动更新目录/页码
    settings = doc.settings.element
    update = OxmlElement("w:updateFields")
    update.set(qn("w:val"), "true")
    settings.append(update)

    # 从 body 标记后开始
    try:
        start = lines.index("<!-- body -->") + 1
    except ValueError:
        start = 0
    lines = lines[start:]

    i = 0
    last_was_page_break = True  # 正文 section 已经另起一页
    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip("\n")
        s = line.strip()

        if not s:
            i += 1
            continue

        if s == "<!-- toc -->":
            add_toc(doc)
            last_was_page_break = False
            i += 1
            continue

        if s == "<!-- pagebreak -->":
            doc.add_page_break()
            last_was_page_break = True
            i += 1
            continue

        if s.startswith("<!--"):
            i += 1
            continue

        # 代码块
        if s.startswith("```"):
            i += 1
            code_lines = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            i += 1
            add_code(doc, code_lines)
            last_was_page_break = False
            continue

        # 图片
        m = re.match(r"^!\[(.*?)\]\((.*?)\)\s*$", s)
        if m:
            add_image(doc, m.group(2), m.group(1))
            last_was_page_break = False
            i += 1
            continue

        # 表格
        if s.startswith("|"):
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                table_lines.append(lines[i])
                i += 1
            header, rows = parse_table(table_lines)
            if header:
                add_table(doc, header, rows)
            last_was_page_break = False
            continue

        # 标题
        m = re.match(r"^(#{1,4})\s+(.*)$", s)
        if m:
            level = len(m.group(1))
            text = m.group(2).strip()
            if level == 1:
                h = doc.add_heading(text, level=1)
                if text != "摘要":
                    h.paragraph_format.page_break_before = True
                last_was_page_break = False
            elif level == 2:
                doc.add_heading(text, level=2)
                last_was_page_break = False
            elif level == 3:
                doc.add_heading(text, level=3)
                last_was_page_break = False
            else:
                p = doc.add_paragraph()
                p.paragraph_format.first_line_indent = Pt(0)
                run = p.add_run(text)
                set_run_font(run, FONT_HEI, 12, bold=True)
                last_was_page_break = False
            i += 1
            continue

        # 图/表题注
        m = re.match(r"^\*{1,2}((?:图|表)\s*\d.*?)\*{1,2}$", s)
        if m:
            add_caption(doc, m.group(1))
            last_was_page_break = False
            i += 1
            continue

        # 引用/说明
        if s.startswith(">"):
            quote = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                quote.append(re.sub(r"^>\s?", "", lines[i].strip()))
                i += 1
            add_note(doc, " ".join(quote))
            last_was_page_break = False
            continue

        # 列表
        if s.startswith("- ") or s.startswith("* "):
            add_bullet(doc, s[2:].strip())
            last_was_page_break = False
            i += 1
            continue
        m = re.match(r"^(\d+)\.\s+(.*)$", s)
        if m:
            add_numbered(doc, m.group(1), m.group(2).strip())
            last_was_page_break = False
            i += 1
            continue

        # 普通段落：合并连续非空、非特殊行
        para_lines = [s]
        i += 1
        while i < len(lines):
            nxt = lines[i].strip()
            if not nxt:
                break
            if nxt.startswith(("#", "|", "```", "!", ">", "- ", "* ", "<!--")):
                break
            if re.match(r"^\d+\.\s+", nxt):
                break
            if re.match(r"^\*{1,2}((?:图|表)\s*\d.*?)\*{1,2}$", nxt):
                break
            para_lines.append(nxt)
            i += 1
        add_para(doc, "".join(para_lines))
        last_was_page_break = False

    doc.save(str(OUT_PATH))
    print(f"wrote {OUT_PATH}")


if __name__ == "__main__":
    build()
