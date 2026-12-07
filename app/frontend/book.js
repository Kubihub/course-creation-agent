// Turns the course Markdown into a downloadable PDF "book", in the browser.
// Markdown -> HTML (marked) -> pdfmake document (html-to-pdfmake) -> PDF (pdfmake).

const BOOK_COLORS = {
    text: '#0f172a',
    muted: '#64748b',
    accent: '#2563eb',
    tableHeader: '#f1f5f9',
};

// pdfmake's built-in font (Roboto) has no emoji, so drop them instead of printing empty boxes
function stripEmoji(text) {
    return text.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '');
}

function slugify(text) {
    const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return slug.slice(0, 80) || 'course';
}

// A4 is 595 x 842 pt
const PAGE_MARGIN = 64;
const PAGE_TOP_BOTTOM_MARGIN = 72;
const CONTENT_WIDTH = 595 - 2 * PAGE_MARGIN;

// A ### heading, or a paragraph that is just a bold label like "**Resources:**"
function isHeadline(node) {
    if (node.nodeName === 'H3' || node.nodeName === 'H4') return true;
    if (node.nodeName !== 'P' || !Array.isArray(node.text)) return false;
    const parts = node.text.filter(part => String(part.text ?? part).trim() !== '');
    return parts.length === 1 && parts[0].bold === true;
}

// Never leave a heading alone at the bottom of a page: if it would start in the
// last 10% of the page's text area, move it to the next page.
function keepHeadlineWithText(currentNode) {
    return currentNode.headlineLevel === 1 && currentNode.startPosition.verticalRatio > 0.9;
}

// The model often writes its own "## Table of Contents"; the book builds a real one with page numbers
function removeOwnContents(container) {
    for (const h2 of container.querySelectorAll(':scope > h2')) {
        if (/^(table of )?contents$/i.test(h2.textContent.trim())) {
            while (h2.nextElementSibling && h2.nextElementSibling.tagName !== 'H2') {
                h2.nextElementSibling.remove();
            }
            h2.remove();
        }
    }
}

// Takes the course's # title for the cover and returns the rest as HTML
function splitTitle(markdown, fallbackTitle) {
    const container = document.createElement('div');
    container.innerHTML = marked.parse(stripEmoji(markdown));
    removeOwnContents(container);
    const h1 = container.querySelector(':scope > h1');
    if (!h1) {
        return { title: fallbackTitle, html: container.innerHTML };
    }
    // Anything before the title is the model chatting ("Okay, here's a course..."), not the course
    while (container.firstChild !== h1) {
        container.removeChild(container.firstChild);
    }
    h1.remove();
    return { title: h1.textContent.trim() || fallbackTitle, html: container.innerHTML };
}

function buildCourseBook(markdown, topic) {
    const { title, html } = splitTitle(markdown, topic || 'Your Course');

    const body = htmlToPdfmake(html, {
        removeExtraBlanks: true,
        defaultStyles: {
            h2: { fontSize: 22, bold: true, color: BOOK_COLORS.text, marginBottom: 14 },
            h3: { fontSize: 15, bold: true, color: BOOK_COLORS.text, marginTop: 12, marginBottom: 6 },
            h4: { fontSize: 13, bold: true, color: BOOK_COLORS.text, marginTop: 10, marginBottom: 4 },
            p: { margin: [0, 0, 0, 8] },
            ul: { marginBottom: 8, marginLeft: 8 },
            ol: { marginBottom: 8, marginLeft: 8 },
            a: { color: BOOK_COLORS.accent, decoration: 'underline' },
            table: { marginBottom: 10 },
            th: { bold: true, fillColor: BOOK_COLORS.tableHeader },
        },
    });

    // Every ## section becomes a chapter: listed in the contents, starting on a new page
    let chapters = 0;
    for (const node of body) {
        if (node.nodeName === 'H2') {
            node.tocItem = true;
            node.pageBreak = 'before';
            chapters++;
        } else if (isHeadline(node)) {
            node.headlineLevel = 1; // see keepHeadlineWithText
        } else if (node.nodeName === 'HR') {
            // html-to-pdfmake draws a fixed 514pt line; fit it to the page
            for (const line of node.canvas || []) line.x2 = Math.min(line.x2, CONTENT_WIDTH);
        }
    }
    if (body.length > 0) {
        body[0].pageBreak = 'before';
    }

    const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    const cover = [
        { text: 'COURSE BOOK', style: 'eyebrow', margin: [0, 180, 0, 16] },
        { text: title, style: 'coverTitle' },
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 120, y2: 0, lineWidth: 3, lineColor: BOOK_COLORS.accent }], margin: [0, 24, 0, 24] },
        { text: 'Researched, fact-checked and written by a team of AI agents.', style: 'coverSubtitle' },
        { text: date, style: 'coverMeta' },
    ];

    const contents = chapters === 0 ? [] : [{
        toc: {
            title: { text: 'Contents', style: 'tocTitle' },
            textStyle: { fontSize: 12 },
            numberStyle: { fontSize: 12, color: BOOK_COLORS.muted },
        },
        pageBreak: 'before',
    }];

    const about = [
        { text: 'About this book', style: 'aboutTitle', pageBreak: 'before' },
        { text: 'This course was created with the AI Course Creator. A Researcher agent gathered information from the web, a Judge agent checked whether it was good enough, and a Content Builder agent wrote it up as a course.' },
        { text: 'AI can make mistakes. Check important facts against the sources cited in the text before relying on them.', margin: [0, 8, 0, 0] },
        { text: `Created ${date}.`, color: BOOK_COLORS.muted, margin: [0, 8, 0, 0] },
    ];

    // The cover and contents pages have no running header
    const frontPages = chapters === 0 ? 1 : 2;

    return {
        info: { title, creator: 'AI Course Creator' },
        pageSize: 'A4',
        pageMargins: [PAGE_MARGIN, PAGE_TOP_BOTTOM_MARGIN, PAGE_MARGIN, PAGE_TOP_BOTTOM_MARGIN],
        pageBreakBefore: keepHeadlineWithText,
        header: (page) => page <= frontPages ? null : {
            text: title, alignment: 'right', fontSize: 8, color: BOOK_COLORS.muted, margin: [PAGE_MARGIN, 36, PAGE_MARGIN, 0],
        },
        footer: (page, pageCount) => page === 1 ? null : {
            text: `${page} / ${pageCount}`, alignment: 'center', fontSize: 9, color: BOOK_COLORS.muted, margin: [0, 28, 0, 0],
        },
        content: [...cover, ...contents, ...body, ...about],
        defaultStyle: { font: 'Roboto', fontSize: 11, lineHeight: 1.35, color: BOOK_COLORS.text },
        styles: {
            eyebrow: { fontSize: 10, bold: true, characterSpacing: 2, color: BOOK_COLORS.accent },
            coverTitle: { fontSize: 32, bold: true, lineHeight: 1.15 },
            coverSubtitle: { fontSize: 13, color: BOOK_COLORS.muted },
            coverMeta: { fontSize: 11, color: BOOK_COLORS.muted, margin: [0, 8, 0, 0] },
            tocTitle: { fontSize: 22, bold: true, margin: [0, 0, 0, 16] },
            aboutTitle: { fontSize: 18, bold: true, margin: [0, 0, 0, 12] },
        },
    };
}

function downloadCourseBook(markdown, topic) {
    const doc = buildCourseBook(markdown, topic);
    pdfMake.createPdf(doc).download(`${slugify(doc.info.title)}.pdf`);
}
