/* ============================================================
   ذاكر بذكاء | Zakir — Client-Side PDF Processing & Local Analyzer
   File: pdf-worker.js
   ============================================================ */

(function (global) {
  'use strict';

  const PDFJS_WORKER_URL =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  function ensurePdfJsReady() {
    if (!global.pdfjsLib) {
      throw new Error(
        'مكتبة PDF.js غير محملة حالياً. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.'
      );
    }
    if (!global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
    }
    return global.pdfjsLib;
  }

  /**
   * Reconstruct readable lines from PDF.js textContent items.
   * Respects line Y positions and RTL/LTR ordering.
   */
  function extractStructuredTextFromItems(items) {
    if (!Array.isArray(items) || items.length === 0) return '';

    const lineBuckets = [];
    const yTolerance = 4;

    for (const item of items) {
      const str = (item.str || '').replace(/\u0000/g, '').trim();
      if (!str) continue;

      const x = item.transform ? item.transform[4] : 0;
      const y = item.transform ? item.transform[5] : 0;

      let bucket = lineBuckets.find((b) => Math.abs(b.y - y) <= yTolerance);
      if (!bucket) {
        bucket = { y, items: [] };
        lineBuckets.push(bucket);
      }
      bucket.items.push({ str, x });
    }

    // Sort lines top to bottom (descending Y in PDF coordinate space)
    lineBuckets.sort((a, b) => b.y - a.y);

    const arabicRegex = /[\u0600-\u06FF]/;
    const lines = lineBuckets.map((bucket) => {
      const sampleText = bucket.items.map((i) => i.str).join(' ');
      const isArabicLine = arabicRegex.test(sampleText);

      // For Arabic lines in PDF coordinate space, sort right-to-left (descending X)
      bucket.items.sort((a, b) => (isArabicLine ? b.x - a.x : a.x - b.x));

      return bucket.items
        .map((i) => i.str)
        .join(' ')
        .replace(/\s+([،.:؛!؟])/g, '$1')
        .replace(/([(\[])\s+/g, '$1')
        .replace(/\s+([)\]])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
    });

    return lines.filter(Boolean).join('\n');
  }

  /**
   * Extract text page-by-page from a File object (PDF) with live progress callback.
   */
  async function extractPdfText(file, onProgress) {
    const pdfjsLib = ensurePdfJsReady();
    const arrayBuffer = await file.arrayBuffer();

    const notify = (payload) => {
      if (typeof onProgress === 'function') onProgress(payload);
    };

    notify({ currentPage: 0, totalPages: 1, percent: 5, statusText: 'جاري فتح الملف...' });

    let pdfDoc;
    try {
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      pdfDoc = await loadingTask.promise;
    } catch (err) {
      // Fallback without worker (useful when opened directly via file:// in strict browsers)
      notify({ currentPage: 0, totalPages: 1, percent: 8, statusText: 'تفعيل وضع القراءة الاحتياطي...' });
      const fallbackTask = pdfjsLib.getDocument({
        data: arrayBuffer.slice(0),
        disableWorker: true,
      });
      pdfDoc = await fallbackTask.promise;
    }

    const totalPages = pdfDoc.numPages;
    const pages = [];
    let totalWords = 0;

    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent({ normalizeWhitespace: true });
      const text = extractStructuredTextFromItems(textContent.items);
      const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
      totalWords += words;

      pages.push({
        pageNum,
        text,
        words,
      });

      const percent = Math.min(98, Math.round((pageNum / totalPages) * 95) + 3);
      notify({
        currentPage: pageNum,
        totalPages,
        percent,
        statusText: `جاري قراءة صفحة ${pageNum} من ${totalPages}...`,
      });
    }

    const chapters = detectChapters(pages);

    notify({
      currentPage: totalPages,
      totalPages,
      percent: 100,
      statusText: 'اكتملت قراءة الملف بنجاح!',
    });

    return {
      totalPages,
      totalWords,
      pages,
      chapters,
      hasReadableText: totalWords > 10,
    };
  }

  /**
   * Auto-detect chapters / sections / major headings from extracted pages.
   */
  function detectChapters(pages) {
    const headingPatterns = [
      /^(الفصل|الباب|الوحدة|المحاضرة|الدرس|المبحث|القسم|أولاً|ثانياً|ثالثاً|رابعاً|خامساً)\s+.{2,70}$/,
      /^(chapter|unit|lesson|section|module|lecture)\s+\d*[:.\-]?\s*.{2,70}$/i,
      /^(\d+|[١-٩]+)[\.\-\)]\s+.{4,65}$/,
    ];

    const chapters = [];
    const seen = new Set();

    for (const page of pages) {
      const lines = (page.text || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length >= 5 && l.length <= 75);

      for (const line of lines) {
        if (headingPatterns.some((rx) => rx.test(line))) {
          const normalized = line.replace(/\s+/g, ' ').trim();
          if (!seen.has(normalized)) {
            seen.add(normalized);
            chapters.push({
              id: `ch_${chapters.length + 1}`,
              title: normalized,
              startPage: page.pageNum,
            });
          }
        }
        if (chapters.length >= 16) break;
      }
      if (chapters.length >= 16) break;
    }

    // Assign endPage ranges
    for (let i = 0; i < chapters.length; i++) {
      chapters[i].endPage =
        i + 1 < chapters.length
          ? Math.max(chapters[i].startPage, chapters[i + 1].startPage - 1)
          : pages.length;
    }

    // Fallback chunks if PDF has no explicit headings
    if (chapters.length === 0 && pages.length > 0) {
      const chunkCount = Math.min(4, Math.max(1, Math.ceil(pages.length / 4)));
      const size = Math.ceil(pages.length / chunkCount);
      for (let i = 0; i < chunkCount; i++) {
        const startPage = i * size + 1;
        const endPage = Math.min(pages.length, (i + 1) * size);
        if (startPage <= pages.length) {
          chapters.push({
            id: `ch_${i + 1}`,
            title:
              chunkCount === 1
                ? `محتوى الملف (صفحة 1 - ${pages.length})`
                : `القسم ${i + 1} (صفحة ${startPage} - ${endPage})`,
            startPage,
            endPage,
          });
        }
      }
    }

    return chapters;
  }

  /**
   * Build safe, page-annotated text context for Gemini prompts.
   */
  function buildPromptContext(fileObj, options = {}) {
    const { focus = 'all', chapterId = '', maxChars = 48000 } = options;
    let targetPages = fileObj.pages || [];

    if (focus === 'chapter' && chapterId) {
      const ch = (fileObj.chapters || []).find((c) => c.id === chapterId);
      if (ch) {
        const filtered = targetPages.filter(
          (p) => p.pageNum >= ch.startPage && p.pageNum <= ch.endPage
        );
        if (filtered.length > 0) targetPages = filtered;
      }
    }

    const formatted = targetPages
      .map((p) => `--- [صفحة ${p.pageNum}] ---\n${p.text || ''}`)
      .join('\n\n');

    if (formatted.length <= maxChars) return formatted;

    // Smart even sampling so beginning, middle, and end of the PDF are represented
    const perPageBudget = Math.max(300, Math.floor(maxChars / targetPages.length));
    let out = '';
    for (const p of targetPages) {
      const snippet = (p.text || '').slice(0, perPageBudget);
      const block = `--- [صفحة ${p.pageNum}] ---\n${snippet}\n\n`;
      if (out.length + block.length > maxChars) break;
      out += block;
    }
    return out;
  }

  /**
   * Extract clean sentences with their exact page number for local demo analysis.
   */
  function extractSentencesWithPages(pages) {
    const results = [];
    for (const page of pages || []) {
      const clean = (page.text || '').replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
      if (!clean) continue;
      const parts = clean
        .split(/(?<=[\.!\؟؛])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 28 && s.length <= 260);
      for (const s of parts) {
        results.push({ text: s, pageNum: page.pageNum });
      }
    }
    return results;
  }

  /**
   * Local Smart Analyzer (Demo Mode) — analyzes ANY uploaded PDF text without an API key,
   * guaranteeing all summaries, quotes, and questions come strictly from the PDF content.
   */
  function analyzePdfLocally(fileObj) {
    const pages = fileObj.pages || [];
    const chapters = fileObj.chapters || [];
    const sentences = extractSentencesWithPages(pages);

    // 1. Comprehensive Summary grouped by chapters
    const comprehensiveSections = chapters.slice(0, 6).map((ch) => {
      const chPages = pages.filter((p) => p.pageNum >= ch.startPage && p.pageNum <= ch.endPage);
      const chSentences = extractSentencesWithPages(chPages);
      const picked = chSentences.slice(0, 5);

      return {
        heading: ch.title,
        pageRange:
          ch.startPage === ch.endPage
            ? `صفحة ${ch.startPage}`
            : `صفحة ${ch.startPage} - ${ch.endPage}`,
        overview:
          picked.length > 0
            ? picked[0].text
            : `يتناول هذا القسم الموضوعات الأساسية الواردة في الصفحات من ${ch.startPage} إلى ${ch.endPage}.`,
        points: picked.slice(0, 4).map((s) => ({
          text: s.text,
          page: s.pageNum,
        })),
      };
    });

    if (comprehensiveSections.length === 0) {
      comprehensiveSections.push({
        heading: 'نظرة عامة على الملف',
        pageRange: `صفحة 1 - ${fileObj.totalPages || 1}`,
        overview:
          'لم يُعثر على نص كافٍ داخل هذا الملف (قد يكون ملفاً مصوراً / ممسوحاً ضوئياً).',
        points: [
          {
            text: 'للحصول على أفضل نتيجة، استخدم ملف PDF نصياً قابلاً للنسخ والتحديد.',
            page: 1,
          },
        ],
      });
    }

    // 2. Quick Night-Before Points (max 15)
    const quickPoints = [];
    const step = Math.max(1, Math.floor(sentences.length / 15));
    for (let i = 0; i < sentences.length && quickPoints.length < 15; i += step) {
      quickPoints.push({
        text: sentences[i].text,
        page: sentences[i].pageNum,
      });
    }
    if (quickPoints.length === 0) {
      quickPoints.push({
        text: 'ارفع ملف PDF يحتوي على نص واضح أو أضف مفتاح Gemini API لتحليل أعمق.',
        page: 1,
      });
    }

    // 3. Interactive Mind Map
    const mindMap = {
      title: fileObj.name.replace(/\.pdf$/i, ''),
      branches: chapters.slice(0, 6).map((ch) => {
        const chPages = pages.filter((p) => p.pageNum >= ch.startPage && p.pageNum <= ch.endPage);
        const chSentences = extractSentencesWithPages(chPages).slice(0, 4);
        return {
          title: ch.title,
          page: ch.startPage,
          children:
            chSentences.length > 0
              ? chSentences.map((s) =>
                  s.text.length > 85 ? s.text.slice(0, 82) + '...' : s.text
                )
              : [`محتوى الصفحة ${ch.startPage}`],
        };
      }),
    };

    // 4. Glossary Terms (pattern-matched definitions from PDF text)
    const glossary = [];
    const defRegex = /^(.{3,35}?)\s*(?:هو|هي|يُعرَّف بأنه|يعرف بأنه|تعني|يعني|تشير إلى|يشير إلى|:)\s+(.{18,160})$/;
    const seenTerms = new Set();

    for (const s of sentences) {
      const m = s.text.match(defRegex);
      if (m) {
        const term = m[1].replace(/^[\-\•\*\d\.]+\s*/, '').trim();
        const def = m[2].trim();
        if (term.length >= 2 && term.split(' ').length <= 5 && !seenTerms.has(term)) {
          seenTerms.add(term);
          glossary.push({
            term,
            definition: def,
            example: s.text,
            page: s.pageNum,
          });
        }
      }
      if (glossary.length >= 12) break;
    }

    // Fallback: extract key repeated words/phrases with their real sentence
    if (glossary.length < 4 && sentences.length > 0) {
      const stopWords = new Set([
        'هذا', 'هذه', 'الذي', 'التي', 'الذين', 'على', 'إلى', 'من', 'في', 'عن', 'مع', 'بين',
        'كما', 'حيث', 'لكن', 'أكثر', 'يمكن', 'خلال', 'بعد', 'قبل', 'عند', 'كل', 'بعض', 'ذلك',
        'تلك', 'هناك', 'وهو', 'وهي', 'أنها', 'أنه', 'إن', 'أن', 'كان', 'كانت', 'يكون', 'تكون',
        'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were',
      ]);
      const freq = new Map();
      for (const s of sentences) {
        const words = s.text
          .replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !stopWords.has(w.toLowerCase()));
        for (const w of words) {
          if (!freq.has(w)) freq.set(w, { count: 0, sample: s });
          freq.get(w).count++;
        }
      }
      const topWords = [...freq.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 8);

      for (const [term, data] of topWords) {
        if (!seenTerms.has(term)) {
          seenTerms.add(term);
          glossary.push({
            term,
            definition: `مصطلح محوري ورد ${data.count} مرات ضمن سياق الملف في صفحة ${data.sample.pageNum}.`,
            example: data.sample.text,
            page: data.sample.pageNum,
          });
        }
      }
    }

    return {
      source: 'demo',
      generatedAt: Date.now(),
      comprehensive: comprehensiveSections,
      quickPoints: quickPoints.slice(0, 15),
      mindMap,
      glossary,
    };
  }

  /**
   * Local Quiz Generator (Demo Mode) — generates realistic questions directly from PDF text.
   */
  function generateLocalQuiz(fileObj, config) {
    const {
      count = 10,
      difficulty = 'medium',
      type = 'mixed',
      focus = 'all',
      chapterId = '',
    } = config;

    let targetPages = fileObj.pages || [];
    if (focus === 'chapter' && chapterId) {
      const ch = (fileObj.chapters || []).find((c) => c.id === chapterId);
      if (ch) {
        const filtered = targetPages.filter(
          (p) => p.pageNum >= ch.startPage && p.pageNum <= ch.endPage
        );
        if (filtered.length > 0) targetPages = filtered;
      }
    }

    // Use rich curated question bank if this is the built-in sample file
    if (fileObj.isSample && Array.isArray(SAMPLE_QUESTIONS) && SAMPLE_QUESTIONS.length > 0) {
      let pool = [...SAMPLE_QUESTIONS];
      if (focus === 'chapter' && chapterId) {
        const ch = (fileObj.chapters || []).find((c) => c.id === chapterId);
        if (ch) {
          const chPool = pool.filter((q) => q.page >= ch.startPage && q.page <= ch.endPage);
          if (chPool.length >= 3) pool = chPool;
        }
      }
      if (focus === 'hard') {
        const hardPool = pool.filter((q) => q.difficulty === 'hard' || q.difficulty === 'medium');
        if (hardPool.length >= 3) pool = hardPool;
      }
      if (difficulty !== 'mixed') {
        const diffPool = pool.filter((q) => q.difficulty === difficulty);
        if (diffPool.length >= Math.min(count, 4)) pool = diffPool;
      }
      if (type !== 'mixed') {
        const typePool = pool.filter((q) => q.type === type);
        if (typePool.length >= 3) pool = typePool;
      }

      // Shuffle and pick up to `count`
      const shuffled = pool.sort(() => Math.random() - 0.5);
      const selected = [];
      for (let i = 0; i < Math.min(count, shuffled.length); i++) {
        selected.push({ ...shuffled[i], id: `q_${Date.now()}_${i}` });
      }
      // If user asked for more than available in filtered pool, top up from full sample bank
      if (selected.length < count) {
        const rest = SAMPLE_QUESTIONS.filter(
          (q) => !selected.some((s) => s.question === q.question)
        ).sort(() => Math.random() - 0.5);
        for (const q of rest) {
          if (selected.length >= count) break;
          selected.push({ ...q, id: `q_${Date.now()}_${selected.length}` });
        }
      }
      return selected;
    }

    // Dynamic generation for ANY uploaded PDF in Demo Mode
    const sentences = extractSentencesWithPages(targetPages);
    if (sentences.length === 0) return [];

    const typesPool = type === 'mixed' ? ['mcq', 'tf', 'fill'] : [type];
    const diffPool = difficulty === 'mixed' ? ['easy', 'medium', 'hard'] : [difficulty];
    const questions = [];

    const pickedSentences = sentences
      .slice()
      .sort(() => Math.random() - 0.5)
      .slice(0, Math.min(count * 2, sentences.length));

    const allKeywords = [];
    for (const s of sentences) {
      const ws = s.text
        .replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 5);
      for (const w of ws) {
        if (!allKeywords.includes(w)) allKeywords.push(w);
      }
    }

    for (let i = 0; i < pickedSentences.length && questions.length < count; i++) {
      const sent = pickedSentences[i];
      const qType = typesPool[questions.length % typesPool.length];
      const qDiff = diffPool[questions.length % diffPool.length];
      const ch =
        (fileObj.chapters || []).find(
          (c) => sent.pageNum >= c.startPage && sent.pageNum <= c.endPage
        ) || { title: `صفحة ${sent.pageNum}` };

      const candidates = sent.text
        .replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 5);
      const targetWord = candidates[Math.min(2, candidates.length - 1)] || '';

      if (qType === 'fill' && targetWord) {
        const blanked = sent.text.replace(targetWord, '_______');
        questions.push({
          id: `q_${Date.now()}_${questions.length}`,
          type: 'fill',
          difficulty: qDiff,
          chapter: ch.title,
          question: `أكمل الفراغ التالي وفقاً لما ورد في الملف:\n${blanked}`,
          options: [],
          correctAnswer: targetWord,
          explanation: `بحسب النص المذكور في صفحة ${sent.pageNum}، الكلمة الصحيحة التي تُتم المعنى هي "${targetWord}".`,
          quote: sent.text,
          page: sent.pageNum,
        });
      } else if (qType === 'tf') {
        const isTrue = questions.length % 2 === 0;
        let statement = sent.text;
        let explanation = `العبارة صحيحة تماماً ومطابقة للنص الوارد في صفحة ${sent.pageNum}.`;
        if (!isTrue && targetWord) {
          const fakeWord = allKeywords.find((w) => w !== targetWord) || 'غير ذلك';
          statement = sent.text.replace(targetWord, fakeWord);
          explanation = `العبارة خاطئة لأن النص استبدل كلمة "${targetWord}" بكلمة "${fakeWord}". النص الصحيح موجود في صفحة ${sent.pageNum}.`;
        }
        questions.push({
          id: `q_${Date.now()}_${questions.length}`,
          type: 'tf',
          difficulty: qDiff,
          chapter: ch.title,
          question: `صح أم خطأ: ${statement}`,
          options: ['صح', 'خطأ'],
          correctAnswer: isTrue ? 'صح' : 'خطأ',
          explanation,
          quote: sent.text,
          page: sent.pageNum,
        });
      } else if (targetWord) {
        const blanked = sent.text.replace(targetWord, '.......');
        const distractors = allKeywords
          .filter((w) => w !== targetWord)
          .sort(() => Math.random() - 0.5)
          .slice(0, 3);
        while (distractors.length < 3) {
          distractors.push(`خيار بديل ${distractors.length + 1}`);
        }
        const options = [targetWord, ...distractors].sort(() => Math.random() - 0.5);
        questions.push({
          id: `q_${Date.now()}_${questions.length}`,
          type: 'mcq',
          difficulty: qDiff,
          chapter: ch.title,
          question: `ما الكلمة الأنسب لإكمال العبارة التالية من الملف؟\n"${blanked}"`,
          options,
          correctAnswer: targetWord,
          explanation: `الإجابة الصحيحة هي "${targetWord}" كما ورد نصاً في صفحة ${sent.pageNum} من الملف.`,
          quote: sent.text,
          page: sent.pageNum,
        });
      }
    }

    return questions;
  }

  /* ============================================================
     BUILT-IN SAMPLE STUDY DOCUMENT (so users can explore instantly)
     ============================================================ */
  const SAMPLE_QUESTIONS = [
    {
      type: 'mcq',
      difficulty: 'easy',
      chapter: 'الفصل الأول: مقدمة في الذكاء الاصطناعي',
      question: 'ما هو التعريف الأدق للذكاء الاصطناعي كما ورد في الفصل الأول؟',
      options: [
        'محاكاة القدرات الذهنية البشرية بواسطة الأنظمة الحاسوبية',
        'تصميم معالجات حاسوبية ذات سرعة تخزين مضاعفة فقط',
        'نظام تشغيل مخصص للهواتف الذكية والأجهزة اللوحية',
        'لغة برمجة تستخدم حصرياً في تطوير مواقع الويب',
      ],
      correctAnswer: 'محاكاة القدرات الذهنية البشرية بواسطة الأنظمة الحاسوبية',
      explanation:
        'الذكاء الاصطناعي يهدف إلى بناء أنظمة حاسوبية تستطيع تنفيذ مهام تتطلب عادةً ذكاءً بشرياً مثل الفهم والتعلم والاستنتاج.',
      quote:
        'يُعرَّف الذكاء الاصطناعي بأنه فرع من علوم الحاسوب يهدف إلى محاكاة القدرات الذهنية البشرية بواسطة الأنظمة الحاسوبية لتنفيذ مهام مثل التعلم والاستدلال واتخاذ القرار.',
      page: 1,
    },
    {
      type: 'tf',
      difficulty: 'easy',
      chapter: 'الفصل الأول: مقدمة في الذكاء الاصطناعي',
      question: 'الذكاء الاصطناعي الضيق (ANI) متخصص في أداء مهمة محددة فقط ولا يمتلك وعياً عاماً.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      explanation:
        'كل الأنظمة الحالية تقريباً مثل أنظمة التوصية والترجمة والتعرف على الصور تُصنف ضمن الذكاء الاصطناعي الضيق لأنها بارعة في مهمة واحدة محددة.',
      quote:
        'يتخصص الذكاء الاصطناعي الضيق في أداء مهمة واحدة محددة بكفاءة عالية، مثل الترجمة الآلية أو التعرف على الوجوه، دون أن يمتلك فهماً عاماً خارج نطاق مهمته.',
      page: 2,
    },
    {
      type: 'fill',
      difficulty: 'easy',
      chapter: 'الفصل الأول: مقدمة في الذكاء الاصطناعي',
      question: 'في عام 1956 عُقد مؤتمر _______ الذي اعتُبر نقطة البداية الرسمية لمصطلح الذكاء الاصطناعي.',
      options: [],
      correctAnswer: 'دارتموث',
      explanation:
        'مؤتمر دارتموث عام 1956 جمع رواد المجال وأُطلق فيه لأول مرة مصطلح الذكاء الاصطناعي بشكل رسمي.',
      quote:
        'شكّل مؤتمر دارتموث عام 1956 نقطة التحول الرسمية في التاريخ العلمي للمجال، حيث صيغ مصطلح الذكاء الاصطناعي لأول مرة.',
      page: 3,
    },
    {
      type: 'mcq',
      difficulty: 'medium',
      chapter: 'الفصل الثاني: أنواع تعلم الآلة',
      question: 'أي نوع من تعلم الآلة يعتمد على بيانات موسومة (Labeled Data) تحتوي على المدخلات والمخرجات الصحيحة؟',
      options: [
        'التعلم الخاضع للإشراف (Supervised Learning)',
        'التعلم غير الخاضع للإشراف (Unsupervised Learning)',
        'التعلم التعزيزي (Reinforcement Learning)',
        'التعلم العشوائي المفتوح',
      ],
      correctAnswer: 'التعلم الخاضع للإشراف (Supervised Learning)',
      explanation:
        'في التعلم الخاضع للإشراف، يتعلم النموذج من أمثلة مرفقة بإجاباتها الصحيحة (مثل صور مكتوب عليها "قطة" أو "كلب") حتى يتنبأ بالبيانات الجديدة.',
      quote:
        'يعتمد التعلم الخاضع للإشراف على تدريب النموذج باستخدام بيانات موسومة تتضمن المدخلات مقرونة بالإجابات الصحيحة المتوقعة.',
      page: 4,
    },
    {
      type: 'tf',
      difficulty: 'medium',
      chapter: 'الفصل الثاني: أنواع تعلم الآلة',
      question: 'تُستخدم خوارزميات التجميع (Clustering) بشكل أساسي في التعلم الخاضع للإشراف.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'خطأ',
      explanation:
        'التجميع (Clustering) هو أحد أهم أساليب التعلم غير الخاضع للإشراف لأنه يكتشف الأنماط والمجموعات في بيانات بدون تسميات مسبقة.',
      quote:
        'أما التعلم غير الخاضع للإشراف فيتعامل مع بيانات غير موسومة لاكتشاف الأنماط الخفية، ومن أشهر تطبيقاته خوارزميات التجميع.',
      page: 5,
    },
    {
      type: 'mcq',
      difficulty: 'medium',
      chapter: 'الفصل الثاني: أنواع تعلم الآلة',
      question: 'على ماذا يعتمد التعلم التعزيزي (Reinforcement Learning) لتحسين أداء الوكيل؟',
      options: [
        'نظام المكافآت والعقوبات عبر التفاعل مع البيئة',
        'حفظ جميع قواعد اللغة في جدول ثابت',
        'ضغط حجم البيانات النصية فقط',
        'إلغاء الحاجة لأي تجارب أو أخطاء',
      ],
      correctAnswer: 'نظام المكافآت والعقوبات عبر التفاعل مع البيئة',
      explanation:
        'الوكيل في التعلم التعزيزي يجرب إجراءات مختلفة داخل بيئة معينة، فيحصل على مكافأة عند النجاح أو عقوبة عند الخطأ ليُحسّن قراراته.',
      quote:
        'في التعلم التعزيزي يتفاعل الوكيل مع البيئة ويتخذ قرارات متتابعة، ثم يتلقى مكافأة أو عقوبة تساعده على تعديل سلوكه لتعظيم المكافأة الكلية.',
      page: 6,
    },
    {
      type: 'fill',
      difficulty: 'medium',
      chapter: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
      question: 'الطبقة الموجودة بين طبقة الإدخال وطبقة الإخراج في الشبكة العصبية تُسمى الطبقة _______.',
      options: [],
      correctAnswer: 'المخفية',
      explanation:
        'الطبقات المخفية (Hidden Layers) هي التي تعالج البيانات وتستخلص السمات المعقدة قبل إرسال النتيجة إلى طبقة الإخراج.',
      quote:
        'تتكوّن الشبكة العصبية الاصطناعية من ثلاث مكونات رئيسية: طبقة الإدخال، وطبقة أو أكثر من الطبقات المخفية المسؤولة عن استخلاص الخصائص، وطبقة الإخراج.',
      page: 7,
    },
    {
      type: 'mcq',
      difficulty: 'hard',
      chapter: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
      question: 'ما الدور الرئيسي لخوارزمية الانتشار العكسي (Backpropagation) أثناء التدريب؟',
      options: [
        'تحديث الأوزان لتقليل مقدار الخطأ في توقعات الشبكة',
        'حذف البيانات المكررة من قاعدة البيانات قبل التدريب',
        'تحويل النصوص العربية إلى صور نقطية',
        'زيادة عدد الطبقات المخفية تلقائياً أثناء الاختبار',
      ],
      correctAnswer: 'تحديث الأوزان لتقليل مقدار الخطأ في توقعات الشبكة',
      explanation:
        'الانتشار العكسي يحسب مساهمة كل وزن في الخطأ الكلي ثم يضبط الأوزان في الاتجاه العكسي باستخدام الانحدار التدريجي لتقليل الخطأ.',
      quote:
        'تقوم خوارزمية الانتشار العكسي بحساب تدرج دالة الخطأ وتمريره عكسياً عبر الطبقات لتحديث الأوزان وتقليل الفرق بين التوقع والقيمة الحقيقية.',
      page: 8,
    },
    {
      type: 'tf',
      difficulty: 'hard',
      chapter: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
      question: 'مشكلة الإفراط في التخصيص (Overfitting) تعني أن النموذج يحفظ بيانات التدريب بدقة لكنه يفشل في التعميم على البيانات الجديدة.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      explanation:
        'عندما يصبح النموذج معقداً أكثر من اللازم أو يُدرَّب لفترة طويلة جداً دون تنظيم، يحفظ الضوضاء في بيانات التدريب وتنخفض دقته على بيانات الاختبار.',
      quote:
        'يحدث الإفراط في التخصيص عندما يحفظ النموذج تفاصيل بيانات التدريب والضوضاء المصاحبة لها، مما يؤدي إلى أداء ممتاز أثناء التدريب وضعيف على البيانات الجديدة غير المرئية.',
      page: 9,
    },
    {
      type: 'mcq',
      difficulty: 'hard',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'ما المقياس الأنسب لتقييم نموذج تصنيف عندما تكون فئات البيانات غير متوازنة بشدة؟',
      options: [
        'مقياس F1-Score لأنه يجمع بين الدقة والاستدعاء',
        'السرعة الزمنية لتحميل النموذج في الذاكرة',
        'عدد الأسطر البرمجية في خوارزمية التدريب',
        'حجم شاشة العرض المستخدمة لعرض النتائج',
      ],
      correctAnswer: 'مقياس F1-Score لأنه يجمع بين الدقة والاستدعاء',
      explanation:
        'الدقة الكلية (Accuracy) قد تكون مضللة مع البيانات غير المتوازنة، بينما يوازن مقياس F1-Score بين الدقة (Precision) والاستدعاء (Recall).',
      quote:
        'عندما تكون الفئات غير متوازنة، لا تكفي الدقة الكلية للحكم على النموذج، ويُفضَّل استخدام مقياس F1-Score الذي يجمع بين الدقة والاستدعاء.',
      page: 10,
    },
    {
      type: 'fill',
      difficulty: 'hard',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'لتجنب الإفراط في التخصيص، نلجأ أحياناً إلى تقنية _______ البيانات أو إيقاف التدريب المبكر.',
      options: [],
      correctAnswer: 'توسيع',
      explanation:
        'توسيع البيانات (Data Augmentation) يزيد تنوع أمثلة التدريب مما يمنع النموذج من حفظ الأمثلة نفسها ويعزز قدرته على التعميم.',
      quote:
        'من أبرز الحلول العملية لمشكلة الإفراط في التخصيص: توسيع البيانات، وإضافة معامل التنظيم (Regularization)، واستخدام الإيقاف المبكر أثناء التدريب.',
      page: 9,
    },
    {
      type: 'tf',
      difficulty: 'easy',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'التحيز في بيانات التدريب قد يؤدي إلى قرارات غير عادلة تصدرها أنظمة الذكاء الاصطناعي.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      explanation:
        'النموذج يعكس جودة وعدالة البيانات التي دُرّب عليها؛ لذلك فإن أي تحيز تاريخي في البيانات ينتقل إلى قراراته المستقبلية.',
      quote:
        'يُعد التحيز الخوارزمي من أخطر التحديات الأخلاقية، لأن تدريب الأنظمة على بيانات غير متوازنة أو متحيزة يكرّر التمييز في قراراتها الواقعية.',
      page: 11,
    },
    {
      type: 'mcq',
      difficulty: 'medium',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'ما الهدف الأساسي من مبدأ الشفافية وقابلية التفسير (Explainability) في الذكاء الاصطناعي؟',
      options: [
        'تمكين البشر من فهم أسباب القرارات التي اتخذها النموذج',
        'إخفاء بنية الخوارزمية بالكامل عن الأطباء والخبراء',
        'تقليل دقة النموذج لتسريع زمن الاستجابة',
        'إلغاء جميع قوانين حماية الخصوصية',
      ],
      correctAnswer: 'تمكين البشر من فهم أسباب القرارات التي اتخذها النموذج',
      explanation:
        'في القطاعات الحساسة كالطب والقضاء والتمويل، يجب أن نفهم لماذا اقترح النظام قراراً معيناً قبل الاعتماد عليه.',
      quote:
        'تركّز قابلية التفسير على توضيح الأسباب والمنطق الذي استند إليه النموذج للوصول إلى قراره، وهو أمر ضروري في المجالات الحساسة مثل التشخيص الطبي.',
      page: 12,
    },
    {
      type: 'mcq',
      difficulty: 'easy',
      chapter: 'الفصل الثاني: أنواع تعلم الآلة',
      question: 'أي من الأمثلة التالية يُعد تطبيقاً نموذجياً للتعلم الخاضع للإشراف؟',
      options: [
        'التنبؤ بسعر منزل بناءً على مساحته وموقعه من بيانات سابقة',
        'تقسيم العملاء لمجموعات دون أي تصنيف مسبق',
        'روبوت يتعلم المشي بالمحاولة والخطأ في بيئة محاكاة',
        'إعادة تشغيل الحاسوب عند امتلاء الذاكرة',
      ],
      correctAnswer: 'التنبؤ بسعر منزل بناءً على مساحته وموقعه من بيانات سابقة',
      explanation:
        'التنبؤ بقيمة رقمية (Regression) اعتماداً على بيانات تاريخية موسومة بأسعار معروفة هو مثال كلاسيكي للتعلم الخاضع للإشراف.',
      quote:
        'تشمل مهام التعلم الخاضع للإشراف التصنيف (مثل فرز الرسائل المزعجة) والانحدار (مثل التنبؤ بأسعار العقارات استناداً إلى بيانات تاريخية موسومة).',
      page: 4,
    },
    {
      type: 'fill',
      difficulty: 'medium',
      chapter: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
      question: 'يعتمد التعلم العميق على شبكات عصبية تحتوي على عدد _______ من الطبقات المخفية.',
      options: [],
      correctAnswer: 'كبير',
      explanation:
        'سُمّي التعلم العميق بهذا الاسم لكثرة الطبقات المخفية المتتالية (عمق الشبكة) القادرة على تعلم تمثيلات هرمية معقدة.',
      quote:
        'يتميز التعلم العميق بوجود عدد كبير من الطبقات المخفية المتتابعة التي تُمكّن النموذج من استخلاص الأنماط المعقدة من الصور والصوت والنصوص تلقائياً.',
      page: 7,
    },
    {
      type: 'tf',
      difficulty: 'medium',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'تقسيم البيانات إلى مجموعة تدريب ومجموعة اختبار يهدف لقياس قدرة النموذج على التعميم.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      explanation:
        'نستخدم بيانات التدريب لتعليم النموذج وبيانات الاختبار (التي لم يرها من قبل) لقياس أدائه الحقيقي وقدرته على التعميم.',
      quote:
        'يجب فصل مجموعة الاختبار تماماً عن بيانات التدريب لقياس الأداء الواقعي للنموذج والتحقق من قدرته على التعميم على بيانات جديدة.',
      page: 10,
    },
    {
      type: 'mcq',
      difficulty: 'hard',
      chapter: 'الفصل الأول: مقدمة في الذكاء الاصطناعي',
      question: 'ما الفارق الجوهري بين الذكاء الاصطناعي الضيق (ANI) والذكاء الاصطناعي العام (AGI)؟',
      options: [
        'الضيق يبرع في مهمة محددة بينما العام يُحاكي مرونة العقل البشري في شتى المجالات',
        'الضيق يعمل دون كهرباء بينما العام يحتاج خوادم سحابية',
        'الضيق أقدم تاريخياً لكنه أكثر ذكاءً من العام',
        'لا يوجد أي فارق علمي بين المفهومين',
      ],
      correctAnswer: 'الضيق يبرع في مهمة محددة بينما العام يُحاكي مرونة العقل البشري في شتى المجالات',
      explanation:
        'الذكاء العام (AGI) لا يزال هدفاً بحثياً مستقبلياً يُفترض أن يتعلم أي مهمة معرفية كالإنسان، بعكس الضيق الحالي.',
      quote:
        'على عكس الذكاء الضيق المحدود بمهمة واحدة، يسعى الذكاء الاصطناعي العام إلى امتلاك قدرة ذهنية مرنة تشبه قدرة الإنسان على التعلم ونقل المعرفة بين مجالات مختلفة.',
      page: 2,
    },
    {
      type: 'fill',
      difficulty: 'easy',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'يُقاس أداء النموذج في اكتشاف الحالات الإيجابية الحقيقية باستخدام مقياس _______ (Recall).',
      options: [],
      correctAnswer: 'الاستدعاء',
      explanation:
        'الاستدعاء (Recall) يجيب عن السؤال: من بين كل الحالات الإيجابية الحقيقية، كم حالة نجح النموذج في اكتشافها؟',
      quote:
        'يركّز مقياس الاستدعاء (Recall) على نسبة الحالات الإيجابية الحقيقية التي نجح النموذج في اكتشافها بشكل صحيح.',
      page: 10,
    },
    {
      type: 'tf',
      difficulty: 'hard',
      chapter: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
      question: 'دالة التنشيط (Activation Function) غير الخطية ضرورية لتتعلم الشبكة العصبية علاقات معقدة.',
      options: ['صح', 'خطأ'],
      correctAnswer: 'صح',
      explanation:
        'بدون دوال تنشيط غير خطية مثل ReLU، مهما أضفنا من طبقات مخفية فستبقى الشبكة مجرد معادلة خطية بسيطة لا تتعلم الأنماط المعقدة.',
      quote:
        'تُضيف دوال التنشيط غير الخطية مثل ReLU المرونة اللازمة للشبكة العصبية حتى تتمكن من تمثيل العلاقات والأنماط غير الخطية المعقدة.',
      page: 8,
    },
    {
      type: 'mcq',
      difficulty: 'medium',
      chapter: 'الفصل الرابع: التقييم والأخلاقيات',
      question: 'أي مما يلي يمثل أحد أهم متطلبات حماية خصوصية المستخدمين في أنظمة الذكاء الاصطناعي؟',
      options: [
        'تشفير البيانات الحساسة وتقليل جمع المعلومات غير الضرورية',
        'نشر جميع بيانات التدريب الشخصية على الإنترنت العام',
        'منع المستخدمين من معرفة كيفية استخدام بياناتهم',
        'الاحتفاظ بجميع البيانات للأبد دون سبب تقني',
      ],
      correctAnswer: 'تشفير البيانات الحساسة وتقليل جمع المعلومات غير الضرورية',
      explanation:
        'حماية الخصوصية تقوم على تقليل البيانات المجمّعة لأدنى حد لازم، مع إخفاء الهوية والتشفير والحصول على موافقة المستخدم.',
      quote:
        'تشترط أخلاقيات البيانات احترام خصوصية المستخدمين عبر تشفير البيانات الحساسة، وإخفاء الهوية، والاكتفاء بجمع المعلومات الضرورية فقط.',
      page: 11,
    },
  ];

  function getSampleDocument() {
    const pages = [
      {
        pageNum: 1,
        text: 'الفصل الأول: مقدمة في الذكاء الاصطناعي\nيُعرَّف الذكاء الاصطناعي بأنه فرع من علوم الحاسوب يهدف إلى محاكاة القدرات الذهنية البشرية بواسطة الأنظمة الحاسوبية لتنفيذ مهام مثل التعلم والاستدلال واتخاذ القرار. وقد أصبح اليوم ركيزة أساسية في الطب والتعليم والتجارة والصناعة.',
        words: 39,
      },
      {
        pageNum: 2,
        text: 'أنواع الذكاء الاصطناعي\nيتخصص الذكاء الاصطناعي الضيق في أداء مهمة واحدة محددة بكفاءة عالية، مثل الترجمة الآلية أو التعرف على الوجوه، دون أن يمتلك فهماً عاماً خارج نطاق مهمته. على عكس الذكاء الضيق المحدود بمهمة واحدة، يسعى الذكاء الاصطناعي العام إلى امتلاك قدرة ذهنية مرنة تشبه قدرة الإنسان على التعلم ونقل المعرفة بين مجالات مختلفة.',
        words: 55,
      },
      {
        pageNum: 3,
        text: 'محطات تاريخية\nشكّل مؤتمر دارتموث عام 1956 نقطة التحول الرسمية في التاريخ العلمي للمجال، حيث صيغ مصطلح الذكاء الاصطناعي لأول مرة. ومع تطور المعالجات وتوافر البيانات الضخمة تسارعت الابتكارات الحديثة.',
        words: 29,
      },
      {
        pageNum: 4,
        text: 'الفصل الثاني: أنواع تعلم الآلة\nيعتمد التعلم الخاضع للإشراف على تدريب النموذج باستخدام بيانات موسومة تتضمن المدخلات مقرونة بالإجابات الصحيحة المتوقعة. تشمل مهام التعلم الخاضع للإشراف التصنيف (مثل فرز الرسائل المزعجة) والانحدار (مثل التنبؤ بأسعار العقارات استناداً إلى بيانات تاريخية موسومة).',
        words: 40,
      },
      {
        pageNum: 5,
        text: 'التعلم غير الخاضع للإشراف\nأما التعلم غير الخاضع للإشراف فيتعامل مع بيانات غير موسومة لاكتشاف الأنماط الخفية، ومن أشهر تطبيقاته خوارزميات التجميع التي تقسم البيانات إلى فئات متشابهة تلقائياً.',
        words: 28,
      },
      {
        pageNum: 6,
        text: 'التعلم التعزيزي\nفي التعلم التعزيزي يتفاعل الوكيل مع البيئة ويتخذ قرارات متتابعة، ثم يتلقى مكافأة أو عقوبة تساعده على تعديل سلوكه لتعظيم المكافأة الكلية عبر الزمن.',
        words: 25,
      },
      {
        pageNum: 7,
        text: 'الفصل الثالث: الشبكات العصبية والتعلم العميق\nتتكوّن الشبكة العصبية الاصطناعية من ثلاث مكونات رئيسية: طبقة الإدخال، وطبقة أو أكثر من الطبقات المخفية المسؤولة عن استخلاص الخصائص، وطبقة الإخراج. يتميز التعلم العميق بوجود عدد كبير من الطبقات المخفية المتتابعة التي تُمكّن النموذج من استخلاص الأنماط المعقدة من الصور والصوت والنصوص تلقائياً.',
        words: 49,
      },
      {
        pageNum: 8,
        text: 'التدريب والانتشار العكسي\nتقوم خوارزمية الانتشار العكسي بحساب تدرج دالة الخطأ وتمريره عكسياً عبر الطبقات لتحديث الأوزان وتقليل الفرق بين التوقع والقيمة الحقيقية. تُضيف دوال التنشيط غير الخطية مثل ReLU المرونة اللازمة للشبكة العصبية حتى تتمكن من تمثيل العلاقات والأنماط غير الخطية المعقدة.',
        words: 42,
      },
      {
        pageNum: 9,
        text: 'الإفراط في التخصيص\nيحدث الإفراط في التخصيص عندما يحفظ النموذج تفاصيل بيانات التدريب والضوضاء المصاحبة لها، مما يؤدي إلى أداء ممتاز أثناء التدريب وضعيف على البيانات الجديدة غير المرئية. من أبرز الحلول العملية لمشكلة الإفراط في التخصيص: توسيع البيانات، وإضافة معامل التنظيم (Regularization)، واستخدام الإيقاف المبكر أثناء التدريب.',
        words: 46,
      },
      {
        pageNum: 10,
        text: 'الفصل الرابع: التقييم والأخلاقيات\nيجب فصل مجموعة الاختبار تماماً عن بيانات التدريب لقياس الأداء الواقعي للنموذج والتحقق من قدرته على التعميم على بيانات جديدة. عندما تكون الفئات غير متوازنة، لا تكفي الدقة الكلية للحكم على النموذج، ويُفضَّل استخدام مقياس F1-Score الذي يجمع بين الدقة والاستدعاء. يركّز مقياس الاستدعاء (Recall) على نسبة الحالات الإيجابية الحقيقية التي نجح النموذج في اكتشافها بشكل صحيح.',
        words: 59,
      },
      {
        pageNum: 11,
        text: 'التحيز والخصوصية\nيُعد التحيز الخوارزمي من أخطر التحديات الأخلاقية، لأن تدريب الأنظمة على بيانات غير متوازنة أو متحيزة يكرّر التمييز في قراراتها الواقعية. تشترط أخلاقيات البيانات احترام خصوصية المستخدمين عبر تشفير البيانات الحساسة، وإخفاء الهوية، والاكتفاء بجمع المعلومات الضرورية فقط.',
        words: 36,
      },
      {
        pageNum: 12,
        text: 'الشفافية وقابلية التفسير\nتركّز قابلية التفسير على توضيح الأسباب والمنطق الذي استند إليه النموذج للوصول إلى قراره، وهو أمر ضروري في المجالات الحساسة مثل التشخيص الطبي والقرارات المالية والقانونية لضمان الثقة والمساءلة.',
        words: 31,
      },
    ];

    const chapters = [
      { id: 'ch_1', title: 'الفصل الأول: مقدمة في الذكاء الاصطناعي', startPage: 1, endPage: 3 },
      { id: 'ch_2', title: 'الفصل الثاني: أنواع تعلم الآلة', startPage: 4, endPage: 6 },
      { id: 'ch_3', title: 'الفصل الثالث: الشبكات العصبية والتعلم العميق', startPage: 7, endPage: 9 },
      { id: 'ch_4', title: 'الفصل الرابع: التقييم والأخلاقيات', startPage: 10, endPage: 12 },
    ];

    const summary = {
      source: 'demo',
      generatedAt: Date.now(),
      comprehensive: [
        {
          heading: 'الفصل الأول: مقدمة في الذكاء الاصطناعي',
          pageRange: 'صفحة 1 - 3',
          overview:
            'يتناول هذا الفصل مفهوم الذكاء الاصطناعي وتطوره التاريخي والفرق الجوهري بين الذكاء الضيق المستخدم اليوم والذكاء العام المستقبلي.',
          points: [
            { text: 'الذكاء الاصطناعي يحاكي القدرات الذهنية البشرية مثل التعلم والاستدلال واتخاذ القرار.', page: 1 },
            { text: 'الذكاء الضيق (ANI) يتخصص في مهمة واحدة محددة كالترجمة والتعرف على الوجوه.', page: 2 },
            { text: 'الذكاء العام (AGI) يهدف لمرونة ذهنية تشمل نقل المعرفة بين مجالات متعددة.', page: 2 },
            { text: 'مؤتمر دارتموث عام 1956 يُعد الانطلاقة الرسمية لمصطلح الذكاء الاصطناعي.', page: 3 },
          ],
        },
        {
          heading: 'الفصل الثاني: أنواع تعلم الآلة',
          pageRange: 'صفحة 4 - 6',
          overview:
            'يستعرض الفصل الأنواع الثلاثة الرئيسية لتعلم الآلة وآلية عمل كل نوع مع أبرز تطبيقاته العملية.',
          points: [
            { text: 'التعلم الخاضع للإشراف يعتمد على بيانات موسومة ويشمل مهام التصنيف والانحدار.', page: 4 },
            { text: 'التعلم غير الخاضع للإشراف يكتشف الأنماط الخفية في بيانات غير موسومة مثل التجميع.', page: 5 },
            { text: 'التعلم التعزيزي يدرّب الوكيل عبر المكافآت والعقوبات عند التفاعل مع البيئة.', page: 6 },
          ],
        },
        {
          heading: 'الفصل الثالث: الشبكات العصبية والتعلم العميق',
          pageRange: 'صفحة 7 - 9',
          overview:
            'يشرح الفصل بنية الشبكات العصبية الاصطناعية وطريقة تدريبها وأهم المشاكل التي تواجهها مثل الإفراط في التخصيص.',
          points: [
            { text: 'تتكوّن الشبكة العصبية من طبقة إدخال وطبقات مخفية وطبقة إخراج.', page: 7 },
            { text: 'التعلم العميق يستخدم عدداً كبيراً من الطبقات المخفية لاستخلاص أنماط معقدة تلقائياً.', page: 7 },
            { text: 'الانتشار العكسي يحدّث الأوزان لتقليل الخطأ، ودوال التنشيط مثل ReLU تضيف اللاخطية.', page: 8 },
            { text: 'توسيع البيانات والتنظيم والإيقاف المبكر تعالج مشكلة الإفراط في التخصيص (Overfitting).', page: 9 },
          ],
        },
        {
          heading: 'الفصل الرابع: التقييم والأخلاقيات',
          pageRange: 'صفحة 10 - 12',
          overview:
            'يركّز الفصل على معايير قياس جودة النماذج بإنصاف وأبرز التحديات الأخلاقية كالتحيز والخصوصية والشفافية.',
          points: [
            { text: 'يجب فصل بيانات الاختبار عن التدريب لقياس القدرة الحقيقية على التعميم.', page: 10 },
            { text: 'مقياس F1-Score أفضل من الدقة الكلية عند عدم توازن الفئات.', page: 10 },
            { text: 'التحيز الخوارزمي ينتقل من بيانات التدريب غير المتوازنة إلى قرارات النظام.', page: 11 },
            { text: 'حماية الخصوصية وقابلية التفسير شرطان أساسيان في المجالات الحساسة كالطب.', page: 12 },
          ],
        },
      ],
      quickPoints: [
        { text: 'الذكاء الاصطناعي يحاكي التفكير البشري عبر الحواسيب للتعلم والاستدلال.', page: 1 },
        { text: 'الأنظمة الحالية كلها تقريباً ذكاء اصطناعي ضيق (ANI) متخصص في مهمة واحدة.', page: 2 },
        { text: 'الذكاء العام (AGI) ما زال هدفاً بحثياً يحاكي مرونة العقل البشري.', page: 2 },
        { text: 'مؤتمر دارتموث 1956 هو الميلاد الرسمي لمصطلح الذكاء الاصطناعي.', page: 3 },
        { text: 'التعلم الخاضع للإشراف = بيانات موسومة (تصنيف وانحدار).', page: 4 },
        { text: 'التعلم غير الخاضع للإشراف = بيانات غير موسومة (تجميع Clustering).', page: 5 },
        { text: 'التعلم التعزيزي = وكيل + بيئة + مكافآت وعقوبات.', page: 6 },
        { text: 'الشبكة العصبية = طبقة إدخال + طبقات مخفية + طبقة إخراج.', page: 7 },
        { text: 'التعلم العميق يتميز بكثرة الطبقات المخفية المتتابعة.', page: 7 },
        { text: 'الانتشار العكسي (Backpropagation) يحدّث الأوزان لتقليل الخطأ.', page: 8 },
        { text: 'دوال التنشيط مثل ReLU ضرورية لتمثيل العلاقات غير الخطية.', page: 8 },
        { text: 'الإفراط في التخصيص (Overfitting) = حفظ التدريب وضعف على البيانات الجديدة.', page: 9 },
        { text: 'مقياس F1-Score يجمع بين الدقة والاستدعاء للفئات غير المتوازنة.', page: 10 },
        { text: 'التحيز في البيانات يؤدي إلى قرارات غير عادلة.', page: 11 },
        { text: 'قابلية التفسير (Explainability) ضرورية للثقة في القرارات الطبية والمالية.', page: 12 },
      ],
      mindMap: {
        title: 'أساسيات الذكاء الاصطناعي وتعلم الآلة',
        branches: [
          {
            title: 'مقدمة وتاريخ المجال',
            page: 1,
            children: [
              'تعريف الذكاء الاصطناعي ومحاكاة العقل البشري',
              'الذكاء الضيق (ANI) مقابل الذكاء العام (AGI)',
              'مؤتمر دارتموث عام 1956',
            ],
          },
          {
            title: 'أنواع تعلم الآلة',
            page: 4,
            children: [
              'الخاضع للإشراف: بيانات موسومة (تصنيف / انحدار)',
              'غير الخاضع للإشراف: التجميع واكتشاف الأنماط',
              'التعزيزي: المكافآت والعقوبات مع البيئة',
            ],
          },
          {
            title: 'الشبكات العصبية والتعلم العميق',
            page: 7,
            children: [
              'الإدخال والطبقات المخفية والإخراج',
              'الانتشار العكسي ودوال التنشيط (ReLU)',
              'علاج الإفراط في التخصيص (Overfitting)',
            ],
          },
          {
            title: 'التقييم والأخلاقيات',
            page: 10,
            children: [
              'فصل التدريب عن الاختبار ومقياس F1-Score',
              'مكافحة التحيز وحماية خصوصية البيانات',
              'الشفافية وقابلية التفسير (Explainability)',
            ],
          },
        ],
      },
      glossary: [
        {
          term: 'الذكاء الاصطناعي الضيق (ANI)',
          definition: 'أنظمة ذكاء اصطناعي متخصصة في أداء مهمة واحدة محددة بكفاءة عالية دون فهم عام.',
          example: 'يتخصص الذكاء الاصطناعي الضيق في أداء مهمة واحدة محددة بكفاءة عالية، مثل الترجمة الآلية أو التعرف على الوجوه.',
          page: 2,
        },
        {
          term: 'التعلم الخاضع للإشراف',
          definition: 'نمط تدريبي يعتمد على بيانات موسومة تحتوي على المدخلات والإجابات الصحيحة معاً.',
          example: 'تشمل مهام التعلم الخاضع للإشراف التصنيف (مثل فرز الرسائل المزعجة) والانحدار (مثل التنبؤ بأسعار العقارات).',
          page: 4,
        },
        {
          term: 'التعلم التعزيزي',
          definition: 'طريقة يتعلم فيها الوكيل اتخاذ القرارات عبر التفاعل مع البيئة والحصول على مكافآت أو عقوبات.',
          example: 'يتخذ قرارات متتابعة، ثم يتلقى مكافأة أو عقوبة تساعده على تعديل سلوكه لتعظيم المكافأة الكلية.',
          page: 6,
        },
        {
          term: 'الانتشار العكسي (Backpropagation)',
          definition: 'خوارزمية لحساب تدرج الخطأ وتعديل أوزان الشبكة العصبية عكسياً لتقليل الخطأ.',
          example: 'تقوم خوارزمية الانتشار العكسي بحساب تدرج دالة الخطأ وتمريره عكسياً عبر الطبقات لتحديث الأوزان.',
          page: 8,
        },
        {
          term: 'الإفراط في التخصيص (Overfitting)',
          definition: 'حالة يحفظ فيها النموذج بيانات التدريب والضوضاء فيضعف أداؤه على البيانات الجديدة.',
          example: 'يحدث الإفراط في التخصيص عندما يحفظ النموذج تفاصيل بيانات التدريب والضوضاء المصاحبة لها.',
          page: 9,
        },
        {
          term: 'مقياس F1-Score',
          definition: 'مقياس تقييم يجمع بين الدقة والاستدعاء ويفيد عند عدم توازن فئات البيانات.',
          example: 'يُفضَّل استخدام مقياس F1-Score الذي يجمع بين الدقة والاستدعاء.',
          page: 10,
        },
        {
          term: 'التحيز الخوارزمي',
          definition: 'ميل النظام لإصدار قرارات غير عادلة نتيجة تدريبه على بيانات متحيزة أو غير متوازنة.',
          example: 'تدريب الأنظمة على بيانات غير متوازنة أو متحيزة يكرّر التمييز في قراراتها الواقعية.',
          page: 11,
        },
        {
          term: 'قابلية التفسير (Explainability)',
          definition: 'القدرة على توضيح الأسباب والمنطق الذي اعتمد عليه النموذج للوصول إلى قراره.',
          example: 'وهو أمر ضروري في المجالات الحساسة مثل التشخيص الطبي والقرارات المالية والقانونية.',
          page: 12,
        },
      ],
    };

    return {
      id: 'sample_ai_101',
      name: 'أساسيات الذكاء الاصطناعي وتعلم الآلة.pdf',
      isSample: true,
      totalPages: pages.length,
      totalWords: pages.reduce((acc, p) => acc + p.words, 0),
      pages,
      chapters,
      summary,
      checkedQuickPoints: [0, 1, 2],
      progress: 25,
      lastStudied: Date.now() - 1000 * 60 * 35,
      createdAt: Date.now() - 1000 * 60 * 60 * 24,
      history: [
        {
          id: 'hist_sample_1',
          date: Date.now() - 1000 * 60 * 60 * 6,
          score: 70,
          correct: 7,
          wrong: 2,
          skipped: 1,
          total: 10,
          durationSec: 215,
          difficulty: 'medium',
          type: 'mixed',
          focus: 'all',
        },
      ],
    };
  }

  global.ZakirPDF = {
    extractPdfText,
    detectChapters,
    buildPromptContext,
    analyzePdfLocally,
    generateLocalQuiz,
    getSampleDocument,
  };
})(window);
