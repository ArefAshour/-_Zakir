/* ============================================================
   ذاكر بذكاء | Zakir — Main Application Logic
   File: app.js
   ============================================================ */

(function () {
  'use strict';

  const STORAGE_KEY = 'zakir_state_v1';
  const QUESTION_TIME_SEC = 60;
  const MINDMAP_ACCENTS = ['#1cb0f6', '#58cc02', '#ce82ff', '#ff9600', '#ff4b4b', '#2ec4b6'];
  const DEFAULT_MODEL = 'gemini-3.8-flash';
  const SUPPORTED_MODELS = ['gemini-3.8-flash', 'gemini-2.5-flash'];

  /* ==================== DEFAULT STATE ==================== */
  let state = {
    theme: 'dark',
    apiKey: '',
    model: DEFAULT_MODEL,
    files: [],
    favorites: [], // array of { id, fileId, fileName, question, type, difficulty, options, correctAnswer, explanation, quote, page, chapter, savedAt }
  };

  /* Runtime UI state (not persisted) */
  let ui = {
    activeView: 'dashboard', // 'dashboard' | 'workspace' | 'quiz' | 'results'
    activeFileId: null,
    wsMode: 'summary', // 'summary' | 'quiz-builder' | 'favorites' | 'history'
    summaryTab: 'comprehensive', // 'comprehensive' | 'quick' | 'mindmap' | 'glossary'
    glossarySearch: '',
    mindmapCollapsed: {}, // { branchIndex: true }
    pendingDeleteId: null,
    quizConfig: {
      count: 10,
      difficulty: 'medium',
      type: 'mixed',
      focus: 'all',
      chapterId: '',
    },
    quizSession: null, // active quiz state
    lastResults: null,
    qTimerId: null,
    totalTimerId: null,
  };

  /* ==================== DOM HELPERS ==================== */
  const $ = (id) => document.getElementById(id);
  const esc = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  function formatDateAr(ts) {
    if (!ts) return 'غير محدد';
    const d = new Date(ts);
    const diffMin = Math.floor((Date.now() - ts) / 60000);
    if (diffMin < 1) return 'الآن';
    if (diffMin < 60) return `منذ ${diffMin} دقيقة`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `منذ ${diffHr} ساعة`;
    try {
      return d.toLocaleDateString('ar-EG', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return d.toLocaleDateString();
    }
  }

  function formatDuration(totalSec) {
    const sec = Math.max(0, Math.floor(totalSec || 0));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function normalizeArabic(text) {
    return String(text ?? '')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '') // remove tashkeel
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[^\u0621-\u064Aa-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isFillAnswerCorrect(userInput, expected) {
    const u = normalizeArabic(userInput);
    const e = normalizeArabic(expected);
    if (!u || !e) return false;
    if (u === e) return true;
    // Allow matching with/without Arabic definite article "ال"
    const stripAl = (s) => s.replace(/^ال/, '');
    if (stripAl(u) === stripAl(e)) return true;
    if (e.length >= 4 && u.includes(e)) return true;
    if (u.length >= 4 && e.includes(u) && u.length >= Math.floor(e.length * 0.75)) return true;
    return false;
  }

  function showToast(message, type = 'info') {
    const container = $('toast-container');
    if (!container) return;
    const colors = {
      success: 'border-duo-green/40 bg-duo-green/15 text-duo-green',
      error: 'border-duo-red/40 bg-duo-red/15 text-duo-red',
      warning: 'border-duo-orange/40 bg-duo-orange/15 text-duo-orange',
      info: 'border-duo-blue/40 bg-duo-blue/15 text-duo-blue',
    };
    const icons = {
      success: '✓',
      error: '!',
      warning: '⚠',
      info: 'ℹ',
    };

    const el = document.createElement('div');
    el.className = `toast-enter pointer-events-auto rounded-2xl border px-4 py-3 shadow-xl backdrop-blur-md flex items-center gap-3 bg-[var(--bg-surface)] ${colors[type] || colors.info}`;
    el.innerHTML = `
      <span class="w-6 h-6 rounded-lg flex items-center justify-center font-cairo font-black text-sm shrink-0 bg-current/10">${icons[type] || 'ℹ'}</span>
      <span class="text-xs sm:text-sm font-cairo font-bold text-[var(--text-primary)] leading-snug">${esc(message)}</span>
    `;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  /* ==================== PERSISTENCE (LocalStorage) ==================== */
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const migratedModel = SUPPORTED_MODELS.includes(parsed.model)
            ? parsed.model
            : DEFAULT_MODEL;
          const needsModelMigration = parsed.model !== migratedModel;
          state = {
            theme: parsed.theme === 'light' ? 'light' : 'dark',
            apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
            model: migratedModel,
            files: Array.isArray(parsed.files) ? parsed.files : [],
            favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
          };
          if (needsModelMigration) saveState();
        }
      } else {
        // First visit: preload sample study file so user can immediately explore every feature
        state.files = [globalSampleFile()];
        saveState();
      }
    } catch (e) {
      console.warn('Failed to load state from LocalStorage:', e);
      state.files = [globalSampleFile()];
    }
  }

  function globalSampleFile() {
    return window.ZakirPDF.getSampleDocument();
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      console.warn('LocalStorage quota warning:', e);
      showToast(
        'مساحة التخزين المحلية ممتلئة تقريباً. حاول حذف بعض الملفات القديمة أو رفع ملفات أصغر حجماً.',
        'warning'
      );
      return false;
    }
  }

  function getActiveFile() {
    return state.files.find((f) => f.id === ui.activeFileId) || null;
  }

  function calcFileStats(file) {
    const history = Array.isArray(file.history) ? file.history : [];
    if (history.length === 0) {
      return { bestScore: null, avgScore: null, attempts: 0 };
    }
    const scores = history.map((h) => Number(h.score) || 0);
    const bestScore = Math.max(...scores);
    const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
    return { bestScore, avgScore, attempts: history.length };
  }

  function recalculateFileProgress(file) {
    const totalQuick = file.summary?.quickPoints?.length || 1;
    const checkedCount = (file.checkedQuickPoints || []).length;
    const quickRatio = Math.min(1, checkedCount / totalQuick);
    const hasQuiz = (file.history || []).length > 0;
    const bestQuiz = hasQuiz ? Math.max(...file.history.map((h) => h.score)) : 0;
    // Balanced formula: 40% reviewing quick points + 60% quiz mastery (min 10% for having opened/summarized)
    const computed = Math.round(quickRatio * 40 + (bestQuiz / 100) * 60);
    file.progress = Math.max(file.summary ? 10 : 0, Math.min(100, computed));
  }

  /* ==================== THEME & AI STATUS ==================== */
  function applyTheme() {
    const root = document.documentElement;
    if (state.theme === 'dark') {
      root.classList.add('dark');
      $('icon-sun').classList.remove('hidden');
      $('icon-moon').classList.add('hidden');
    } else {
      root.classList.remove('dark');
      $('icon-sun').classList.add('hidden');
      $('icon-moon').classList.remove('hidden');
    }
  }

  function updateAiStatusUI() {
    const hasKey = Boolean(state.apiKey && state.apiKey.trim().length > 10);
    const badge = $('btn-ai-status');
    const dot = $('ai-status-dot');
    const text = $('ai-status-text');
    const demoBanner = $('demo-banner');

    if (hasKey) {
      badge.className =
        'hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-cairo font-bold border border-duo-green/35 bg-duo-green/10 text-duo-green transition-all hover:opacity-90';
      dot.className = 'w-2 h-2 rounded-full bg-duo-green animate-pulse';
      text.textContent = 'Gemini متصل';
      demoBanner.classList.add('hidden');
    } else {
      badge.className =
        'hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-cairo font-bold border border-duo-orange/35 bg-duo-orange/10 text-duo-orange transition-all hover:opacity-90';
      dot.className = 'w-2 h-2 rounded-full bg-duo-orange';
      text.textContent = 'وضع التجربة (Demo)';
      if (ui.activeView === 'dashboard') {
        demoBanner.classList.remove('hidden');
      } else {
        demoBanner.classList.add('hidden');
      }
    }

    // Favorites badge
    const favCount = state.favorites.length;
    const favBadge = $('header-fav-count');
    if (favCount > 0) {
      favBadge.textContent = favCount;
      favBadge.classList.remove('hidden');
    } else {
      favBadge.classList.add('hidden');
    }
  }

  /* ==================== VIEW SWITCHING ==================== */
  function stopQuizTimers() {
    if (ui.qTimerId) {
      clearInterval(ui.qTimerId);
      ui.qTimerId = null;
    }
    if (ui.totalTimerId) {
      clearInterval(ui.totalTimerId);
      ui.totalTimerId = null;
    }
  }

  function showView(viewName) {
    stopQuizTimers();
    ui.activeView = viewName;

    $('view-dashboard').classList.toggle('hidden', viewName !== 'dashboard');
    $('view-workspace').classList.toggle('hidden', viewName !== 'workspace');
    $('view-quiz').classList.toggle('hidden', viewName !== 'quiz');
    $('view-results').classList.toggle('hidden', viewName !== 'results');

    updateAiStatusUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ==================== MODALS ==================== */
  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.classList.remove('hidden');
    if (id === 'modal-settings') {
      $('input-api-key').value = state.apiKey || '';
      $('select-gemini-model').value = SUPPORTED_MODELS.includes(state.model)
        ? state.model
        : DEFAULT_MODEL;
      $('settings-test-status').classList.add('hidden');
    } else if (id === 'modal-favorites') {
      renderAllFavoritesModal();
    }
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add('hidden');
  }

  /* ==================== GEMINI 3.8 FLASH API INTEGRATION ==================== */
  function parseJsonSafely(rawText) {
    if (!rawText) throw new Error('رد فارغ من النموذج');
    let cleaned = rawText.trim();
    // Remove markdown code fences if present
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

    try {
      return JSON.parse(cleaned);
    } catch {
      const startObj = cleaned.indexOf('{');
      const endObj = cleaned.lastIndexOf('}');
      if (startObj !== -1 && endObj > startObj) {
        return JSON.parse(cleaned.slice(startObj, endObj + 1));
      }
      const startArr = cleaned.indexOf('[');
      const endArr = cleaned.lastIndexOf(']');
      if (startArr !== -1 && endArr > startArr) {
        return JSON.parse(cleaned.slice(startArr, endArr + 1));
      }
      throw new Error('تعذر قراءة صيغة JSON من رد الذكاء الاصطناعي.');
    }
  }

  async function callGeminiJson(promptText, temperature = 0.25) {
    const apiKey = (state.apiKey || '').trim();
    const model = SUPPORTED_MODELS.includes(state.model) ? state.model : DEFAULT_MODEL;
    if (!apiKey) {
      throw new Error('لا يوجد مفتاح API مفعّل.');
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: promptText }] }],
        generationConfig: {
          temperature,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) {
      let errDetail = `خطأ ${response.status}`;
      try {
        const errJson = await response.json();
        errDetail = errJson?.error?.message || errDetail;
      } catch {
        // ignore
      }
      throw new Error(`فشل الاتصال بـ Gemini API: ${errDetail}`);
    }

    const data = await response.json();
    const text =
      data?.candidates?.[0]?.content?.parts
        ?.map((p) => p.text || '')
        .join('') || '';
    return parseJsonSafely(text);
  }

  async function generateSummaryWithGemini(fileObj) {
    const context = window.ZakirPDF.buildPromptContext(fileObj, { maxChars: 50000 });
    const prompt = `
أنت مساعد مذاكرة عربي فائق الدقة.
قواعد صارمة للغاية:
1. استخدم فقط وحصرياً المعلومات الموجودة في نص الـ PDF المرفق بالأسفل. يُمنع تماماً إضافة أي معلومة من خارج الملف أو من معرفتك العامة.
2. أعد الناتج بصيغة JSON صالحة فقط بدون أي نص خارج JSON.
3. التزم برقم الصفحة الصحيح المذكور داخل الوسوم [صفحة X].
4. اكتب باللغة العربية الفصحى السلسة والبسيطة المناسبة للمذاكرة.

المخطط المطلوب للـ JSON:
{
  "comprehensive": [
    {
      "heading": "عنوان رئيسي من الملف",
      "pageRange": "صفحة X - Y",
      "overview": "فقرة تمهيدية موجزة من محتوى القسم فقط",
      "points": [
        { "text": "فكرة رئيسية دقيقة من الملف", "page": 1 }
      ]
    }
  ],
  "quickPoints": [
    { "text": "نقطة سريعة للمذاكرة ليلة الامتحان (بحد أقصى 15 نقطة)", "page": 1 }
  ],
  "mindMap": {
    "title": "عنوان الملف الرئيسي",
    "branches": [
      {
        "title": "موضوع رئيسي",
        "page": 1,
        "children": ["فكرة فرعية 1", "فكرة فرعية 2", "فكرة فرعية 3"]
      }
    ]
  },
  "glossary": [
    {
      "term": "المصطلح",
      "definition": "التعريف الدقيق من الملف فقط",
      "example": "مثال أو جملة حرفية من الملف توضح المصطلح",
      "page": 1
    }
  ]
}

الشروط العددية:
- comprehensive: بين 3 و 6 أقسام.
- quickPoints: بحد أقصى 15 نقطة مركزة جداً.
- mindMap.branches: بين 3 و 6 فروع رئيسية ولكل فرع 2 إلى 4 نقاط فرعية.
- glossary: بين 5 و 12 مصطلحاً مهماً.

نص ملف الـ PDF:
${context}
`;

    const result = await callGeminiJson(prompt, 0.2);

    // Validate and sanitize structure
    return {
      source: 'gemini',
      model: SUPPORTED_MODELS.includes(state.model) ? state.model : DEFAULT_MODEL,
      generatedAt: Date.now(),
      comprehensive: Array.isArray(result.comprehensive) ? result.comprehensive : [],
      quickPoints: Array.isArray(result.quickPoints) ? result.quickPoints.slice(0, 15) : [],
      mindMap: result.mindMap && Array.isArray(result.mindMap.branches)
        ? result.mindMap
        : { title: fileObj.name.replace(/\.pdf$/i, ''), branches: [] },
      glossary: Array.isArray(result.glossary) ? result.glossary : [],
    };
  }

  async function generateQuizWithGemini(fileObj, config) {
    const { count, difficulty, type, focus, chapterId } = config;
    const context = window.ZakirPDF.buildPromptContext(fileObj, {
      focus,
      chapterId,
      maxChars: 48000,
    });

    const diffMap = {
      easy: 'سهل (تذكر وفهم مباشر)',
      medium: 'متوسط (ربط وفهم وتطبيق)',
      hard: 'صعب (تحليل واستنتاج ومقارنات دقيقة من النص)',
      mixed: 'مختلط (توازن بين سهل ومتوسط وصعب)',
    };

    const typeMap = {
      mcq: 'اختيارات متعددة فقط (type: "mcq") مع 4 خيارات بالضبط',
      tf: 'صح وخطأ فقط (type: "tf") مع options: ["صح", "خطأ"]',
      fill: 'أكمل الفراغ فقط (type: "fill") مع options: [] وكلمة أو كلمتين قصيرتين للإجابة',
      mixed: 'مختلط ومتنوع بين "mcq" و "tf" و "fill"',
    };

    let focusInstruction = 'غطِّ جميع أجزاء النص المرفق بشكل متوازن.';
    if (focus === 'chapter' && chapterId) {
      const ch = (fileObj.chapters || []).find((c) => c.id === chapterId);
      focusInstruction = `ركّز حصرياً على الفصل المحدد: "${ch?.title || ''}".`;
    } else if (focus === 'hard') {
      focusInstruction =
        'ركّز فقط على النقاط الصعبة، العلاقات الدقيقة، المقارنات، والأفكار التي يسهل الخلط بينها في الامتحان.';
    }

    const prompt = `
أنت مُعدّ امتحانات محترف باللغة العربية.
قواعد صارمة جداً:
1. استخدم فقط وحصرياً محتوى نص الـ PDF المرفق بالأسفل. يُمنع منعاً باتاً الاستعانة بأي معلومة خارجية.
2. أنشئ بالضبط ${count} سؤالاً.
3. مستوى الصعوبة المطلوب: ${diffMap[difficulty] || diffMap.medium}.
4. نوع الأسئلة المطلوب: ${typeMap[type] || typeMap.mixed}.
5. التركيز: ${focusInstruction}
6. لكل سؤال يجب إرفاق:
   - explanation: تفسير كامل بالعربي البسيط يشرح لماذا الإجابة صحيحة.
   - quote: اقتباس حرفي قصير ومنسوخ بدقة من نص الـ PDF يدعم الإجابة.
   - page: رقم الصفحة الصحيح (integer) من الوسم [صفحة X].
7. بالنسبة لأسئلة mcq يجب أن يكون correctAnswer مطابقاً حرفياً لأحد عناصر options.
8. بالنسبة لأسئلة tf يجب أن يكون options هو ["صح", "خطأ"] و correctAnswer هو "صح" أو "خطأ".
9. بالنسبة لأسئلة fill يجب أن يحتوي question على علامة _______ ويكون correctAnswer كلمة أو كلمتين محددتين من النص.
10. أعد الناتج بصيغة JSON صالحة فقط مطابقة للمخطط التالي:

{
  "questions": [
    {
      "type": "mcq",
      "difficulty": "medium",
      "chapter": "عنوان الفصل أو القسم",
      "question": "نص السؤال",
      "options": ["خيار 1", "خيار 2", "خيار 3", "خيار 4"],
      "correctAnswer": "خيار 1",
      "explanation": "تفسير بسيط وواضح بالعربية",
      "quote": "اقتباس حرفي من الملف",
      "page": 1
    }
  ]
}

نص ملف الـ PDF:
${context}
`;

    const data = await callGeminiJson(prompt, 0.3);
    const list = Array.isArray(data.questions) ? data.questions : Array.isArray(data) ? data : [];

    return list
      .filter((q) => q && q.question && q.correctAnswer)
      .slice(0, count)
      .map((q, idx) => {
        const qType = ['mcq', 'tf', 'fill'].includes(q.type) ? q.type : 'mcq';
        let options = Array.isArray(q.options) ? q.options.map(String) : [];
        let correctAnswer = String(q.correctAnswer).trim();

        if (qType === 'tf') {
          options = ['صح', 'خطأ'];
          correctAnswer = correctAnswer.includes('خطأ') || correctAnswer.toLowerCase() === 'false'
            ? 'خطأ'
            : 'صح';
        } else if (qType === 'mcq') {
          if (!options.includes(correctAnswer) && options.length > 0) {
            options[0] = correctAnswer;
          }
        } else {
          options = [];
        }

        return {
          id: `g_${Date.now()}_${idx}`,
          type: qType,
          difficulty: ['easy', 'medium', 'hard'].includes(q.difficulty)
            ? q.difficulty
            : difficulty === 'mixed'
              ? 'medium'
              : difficulty,
          chapter: q.chapter || `صفحة ${Number(q.page) || 1}`,
          question: String(q.question).trim(),
          options,
          correctAnswer,
          explanation: String(q.explanation || 'الإجابة مستندة مباشرة إلى نص الملف.').trim(),
          quote: String(q.quote || '').trim(),
          page: Math.max(1, Math.min(fileObj.totalPages || 999, Number(q.page) || 1)),
        };
      });
  }

  /* ==================== DASHBOARD RENDERING ==================== */
  function renderDashboard() {
    // KPI Strip
    const files = state.files;
    const totalFiles = files.length;
    let totalQuizzes = 0;
    let scoresSum = 0;

    for (const f of files) {
      const h = f.history || [];
      totalQuizzes += h.length;
      for (const item of h) {
        scoresSum += Number(item.score) || 0;
      }
    }

    const avgAll = totalQuizzes > 0 ? Math.round(scoresSum / totalQuizzes) : 0;

    $('stat-total-files').textContent = totalFiles;
    $('stat-avg-score').textContent = `${avgAll}%`;
    $('stat-total-quizzes').textContent = totalQuizzes;
    $('stat-total-favorites').textContent = state.favorites.length;

    // Filter & sort
    const query = ($('input-search-files')?.value || '').trim().toLowerCase();
    const sortBy = $('select-sort-files')?.value || 'recent';

    let filtered = files.filter((f) =>
      f.name.toLowerCase().includes(query)
    );

    if (sortBy === 'recent') {
      filtered.sort((a, b) => (b.lastStudied || 0) - (a.lastStudied || 0));
    } else if (sortBy === 'progress') {
      filtered.sort((a, b) => (b.progress || 0) - (a.progress || 0));
    } else if (sortBy === 'name') {
      filtered.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    } else if (sortBy === 'pages') {
      filtered.sort((a, b) => (b.totalPages || 0) - (a.totalPages || 0));
    }

    $('files-count-badge').textContent = filtered.length;

    const grid = $('files-grid');
    const empty = $('files-empty');

    if (filtered.length === 0) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }

    empty.classList.add('hidden');
    grid.innerHTML = filtered
      .map((file) => {
        const stats = calcFileStats(file);
        const progress = Math.max(0, Math.min(100, file.progress || 0));
        const favCount = state.favorites.filter((fv) => fv.fileId === file.id).length;
        const progressColor =
          progress >= 80 ? 'from-duo-green to-[#2ec4b6]' : progress >= 40 ? 'from-duo-blue to-duo-purple' : 'from-duo-orange to-duo-yellow';
        const aiTag = file.summary?.source === 'gemini'
          ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-cairo font-bold bg-duo-green/15 text-duo-green">Gemini AI</span>'
          : file.isSample
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-cairo font-bold bg-duo-purple/15 text-duo-purple">ملف تجريبي</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-cairo font-bold bg-duo-orange/15 text-duo-orange">تحليل محلي</span>';

        return `
          <article class="file-card rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 flex flex-col justify-between gap-4 cursor-pointer" data-open-file="${esc(file.id)}">
            <div>
              <div class="flex items-start justify-between gap-3 mb-3">
                <div class="w-11 h-11 rounded-xl bg-duo-blue/15 text-duo-blue flex items-center justify-center shrink-0">
                  <svg class="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                </div>
                <div class="flex items-center gap-1.5">
                  ${aiTag}
                  <button type="button" data-delete-file="${esc(file.id)}" title="حذف الملف"
                    class="w-8 h-8 rounded-lg border border-transparent hover:border-duo-red/30 hover:bg-duo-red/10 text-[var(--text-muted)] hover:text-duo-red flex items-center justify-center transition-colors">
                    <svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
                  </button>
                </div>
              </div>

              <h3 class="font-cairo font-extrabold text-base leading-snug line-clamp-2 mb-2" title="${esc(file.name)}">
                ${esc(file.name.replace(/\.pdf$/i, ''))}
              </h3>

              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
                <span class="inline-flex items-center gap-1">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
                  ${file.totalPages || 0} صفحة
                </span>
                <span class="inline-flex items-center gap-1">
                  <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                  ${esc(formatDateAr(file.lastStudied))}
                </span>
                ${favCount > 0 ? `<span class="inline-flex items-center gap-1 text-duo-yellow font-bold">★ ${favCount}</span>` : ''}
              </div>
            </div>

            <div class="space-y-3 pt-2 border-t border-[var(--border-color)]">
              <!-- Study Progress -->
              <div>
                <div class="flex items-center justify-between text-xs mb-1.5">
                  <span class="text-[var(--text-muted)] font-cairo font-semibold">نسبة التقدم في المذاكرة</span>
                  <span class="font-cairo font-extrabold">${progress}%</span>
                </div>
                <div class="h-2 rounded-full bg-[var(--bg-card)] overflow-hidden">
                  <div class="h-full rounded-full bg-gradient-to-l ${progressColor} transition-all duration-500" style="width: ${progress}%"></div>
                </div>
              </div>

              <!-- Scores & CTA -->
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 text-[11px] font-cairo font-bold">
                  <span class="px-2 py-1 rounded-lg bg-[var(--bg-card)] text-[var(--text-secondary)]">
                    الأفضل: ${stats.bestScore !== null ? stats.bestScore + '%' : '--'}
                  </span>
                  <span class="px-2 py-1 rounded-lg bg-[var(--bg-card)] text-[var(--text-secondary)]">
                    المتوسط: ${stats.avgScore !== null ? stats.avgScore + '%' : '--'}
                  </span>
                </div>
                <span class="text-xs font-cairo font-extrabold text-duo-blue">فتح ←</span>
              </div>
            </div>
          </article>
        `;
      })
      .join('');

    // Wire card actions
    grid.querySelectorAll('[data-open-file]').forEach((card) => {
      card.addEventListener('click', (e) => {
        const delBtn = e.target.closest('[data-delete-file]');
        if (delBtn) {
          e.stopPropagation();
          promptDeleteFile(delBtn.getAttribute('data-delete-file'));
          return;
        }
        openFileWorkspace(card.getAttribute('data-open-file'));
      });
    });
  }

  function promptDeleteFile(fileId) {
    const file = state.files.find((f) => f.id === fileId);
    if (!file) return;
    ui.pendingDeleteId = fileId;
    $('delete-modal-text').textContent = `هل أنت متأكد من حذف "${file.name}" مع جميع ملخصاته وسجل درجاته وأسئلته المفضلة؟`;
    openModal('modal-delete');
  }

  function confirmDeleteFile() {
    const id = ui.pendingDeleteId;
    if (!id) return;
    state.files = state.files.filter((f) => f.id !== id);
    state.favorites = state.favorites.filter((fv) => fv.fileId !== id);
    saveState();
    ui.pendingDeleteId = null;
    closeModal('modal-delete');
    if (ui.activeFileId === id) {
      ui.activeFileId = null;
      showView('dashboard');
    }
    renderDashboard();
    updateAiStatusUI();
    showToast('تم حذف الملف بنجاح', 'success');
  }

  /* ==================== PDF UPLOAD & PROCESSING ==================== */
  async function handlePdfFilesUpload(fileList) {
    const files = Array.from(fileList || []).filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );

    if (files.length === 0) {
      showToast('من فضلك اختر ملفات بصيغة PDF فقط.', 'warning');
      return;
    }

    openModal('modal-upload');
    const queueEl = $('upload-progress-list');
    queueEl.classList.remove('hidden');

    let lastAddedId = null;

    for (const file of files) {
      const itemId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const row = document.createElement('div');
      row.id = itemId;
      row.className =
        'rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] p-3.5 space-y-2 fade-in';
      row.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="font-cairo font-bold text-xs sm:text-sm truncate">${esc(file.name)}</span>
          <span data-role="pct" class="font-cairo font-extrabold text-xs text-duo-blue shrink-0">0%</span>
        </div>
        <div class="h-2 rounded-full bg-[var(--bg-surface)] overflow-hidden">
          <div data-role="bar" class="h-full rounded-full bg-gradient-to-l from-duo-blue to-duo-green transition-all duration-200" style="width: 4%"></div>
        </div>
        <div data-role="status" class="text-[11px] text-[var(--text-muted)]">جاري تجهيز الملف...</div>
      `;
      queueEl.prepend(row);

      const bar = row.querySelector('[data-role="bar"]');
      const pct = row.querySelector('[data-role="pct"]');
      const status = row.querySelector('[data-role="status"]');

      try {
        const extracted = await window.ZakirPDF.extractPdfText(file, (prog) => {
          bar.style.width = `${prog.percent}%`;
          pct.textContent = `${prog.percent}%`;
          status.textContent = prog.statusText;
        });

        const newFileObj = {
          id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name: file.name,
          isSample: false,
          totalPages: extracted.totalPages,
          totalWords: extracted.totalWords,
          pages: extracted.pages,
          chapters: extracted.chapters,
          summary: null,
          checkedQuickPoints: [],
          progress: 10,
          lastStudied: Date.now(),
          createdAt: Date.now(),
          history: [],
        };

        // Generate initial summary (Gemini if connected, otherwise smart local extraction)
        if (state.apiKey && extracted.hasReadableText) {
          status.textContent = `جاري توليد الملخص الذكي عبر ${SUPPORTED_MODELS.includes(state.model) ? state.model : DEFAULT_MODEL}...`;
          try {
            newFileObj.summary = await generateSummaryWithGemini(newFileObj);
          } catch (aiErr) {
            console.warn('Gemini summary fallback:', aiErr);
            newFileObj.summary = window.ZakirPDF.analyzePdfLocally(newFileObj);
            showToast(
              `تم استخراج الملف، لكن تعذر الاتصال بـ Gemini فاستخدمنا التحليل المحلي: ${aiErr.message}`,
              'warning'
            );
          }
        } else {
          status.textContent = 'جاري تحليل النصوص وبناء الملخص المحلي...';
          newFileObj.summary = window.ZakirPDF.analyzePdfLocally(newFileObj);
        }

        recalculateFileProgress(newFileObj);
        state.files.unshift(newFileObj);
        saveState();
        lastAddedId = newFileObj.id;

        bar.className = 'h-full rounded-full bg-duo-green transition-all duration-300';
        bar.style.width = '100%';
        pct.textContent = '✓ 100%';
        pct.className = 'font-cairo font-extrabold text-xs text-duo-green shrink-0';
        status.textContent = extracted.hasReadableText
          ? `تمت المعالجة: ${extracted.totalPages} صفحة • ${extracted.totalWords} كلمة`
          : `تمت قراءة ${extracted.totalPages} صفحة (تنبيه: الملف قد يكون صوراً بدون نص قابل للنسخ)`;

        showToast(`تمت إضافة "${file.name}" بنجاح!`, 'success');
      } catch (err) {
        console.error(err);
        bar.className = 'h-full rounded-full bg-duo-red';
        bar.style.width = '100%';
        pct.textContent = 'خطأ';
        pct.className = 'font-cairo font-extrabold text-xs text-duo-red shrink-0';
        status.textContent = err.message || 'تعذرت قراءة الملف.';
        showToast(`فشل قراءة "${file.name}": ${err.message}`, 'error');
      }
    }

    renderDashboard();
    // If user uploaded a single file and it succeeded, offer smooth jump into workspace
    if (files.length === 1 && lastAddedId) {
      setTimeout(() => {
        closeModal('modal-upload');
        openFileWorkspace(lastAddedId);
      }, 650);
    }
  }

  /* ==================== FILE WORKSPACE ==================== */
  function openFileWorkspace(fileId, initialMode = 'summary') {
    const file = state.files.find((f) => f.id === fileId);
    if (!file) return;

    ui.activeFileId = fileId;
    ui.wsMode = initialMode;
    ui.mindmapCollapsed = {};
    ui.glossarySearch = '';
    file.lastStudied = Date.now();
    saveState();

    renderWorkspaceHeader(file);
    populateChapterDropdown(file);
    switchWorkspaceMode(initialMode);
    showView('workspace');
  }

  function renderWorkspaceHeader(file) {
    const stats = calcFileStats(file);
    $('ws-file-title').textContent = file.name.replace(/\.pdf$/i, '');
    $('ws-file-pages').textContent = `${file.totalPages || 0} صفحة`;
    $('ws-file-words').textContent = `${(file.totalWords || 0).toLocaleString('ar-EG')} كلمة`;
    $('ws-file-chapters').textContent = `${(file.chapters || []).length} فصول / أقسام`;
    $('ws-file-last-studied').textContent = `آخر دراسة: ${formatDateAr(file.lastStudied)}`;
    $('ws-progress-text').textContent = `${file.progress || 0}%`;
    $('ws-progress-bar').style.width = `${file.progress || 0}%`;
    $('ws-best-score').textContent = stats.bestScore !== null ? `${stats.bestScore}%` : '--';
    $('ws-avg-score').textContent = stats.avgScore !== null ? `${stats.avgScore}%` : '--';
    $('ws-demo-badge').classList.toggle('hidden', !file.isSample);

    const favCount = state.favorites.filter((fv) => fv.fileId === file.id).length;
    $('ws-fav-count-pill').textContent = favCount;
  }

  function populateChapterDropdown(file) {
    const select = $('qb-chapter-select');
    const chapters = file.chapters || [];
    select.innerHTML = chapters
      .map(
        (ch) =>
          `<option value="${esc(ch.id)}">${esc(ch.title)} (ص ${ch.startPage}-${ch.endPage})</option>`
      )
      .join('');
    ui.quizConfig.chapterId = chapters[0]?.id || '';
  }

  function switchWorkspaceMode(mode) {
    ui.wsMode = mode;
    document.querySelectorAll('.ws-mode-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-ws-mode') === mode);
    });

    $('ws-panel-summary').classList.toggle('hidden', mode !== 'summary');
    $('ws-panel-quiz-builder').classList.toggle('hidden', mode !== 'quiz-builder');
    $('ws-panel-favorites').classList.toggle('hidden', mode !== 'favorites');
    $('ws-panel-history').classList.toggle('hidden', mode !== 'history');

    const file = getActiveFile();
    if (!file) return;

    if (mode === 'summary') renderSummaryPanel(file);
    else if (mode === 'quiz-builder') updateQuizBuilderPreview();
    else if (mode === 'favorites') renderWorkspaceFavorites(file);
    else if (mode === 'history') renderWorkspaceHistory(file);
  }

  /* ==================== SUMMARY SECTION (4 TABS) ==================== */
  function renderSummarySkeleton() {
    $('summary-content-card').innerHTML = `
      <div class="space-y-5">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-duo-blue/15 text-duo-blue flex items-center justify-center animate-pulse">
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 2a10 10 0 1 0 10 10"/><path d="M12 6v6l4 2"/></svg>
          </div>
          <div>
            <h3 class="font-cairo font-bold text-base">الذكاء الاصطناعي يقرأ ويلخص الملف...</h3>
            <p class="text-xs text-[var(--text-muted)]">الاعتماد حصرياً على محتوى الـ PDF بدون أي معلومات خارجية</p>
          </div>
        </div>
        <div class="space-y-3">
          <div class="skeleton h-7 w-1/2 rounded-lg"></div>
          <div class="skeleton h-4 w-full rounded-md"></div>
          <div class="skeleton h-4 w-11/12 rounded-md"></div>
          <div class="skeleton h-20 w-full rounded-xl"></div>
          <div class="skeleton h-20 w-full rounded-xl"></div>
        </div>
      </div>
    `;
  }

  function renderSummaryPanel(file) {
    document.querySelectorAll('.summary-subtab').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-summary-tab') === ui.summaryTab);
    });

    if (!file.summary) {
      file.summary = window.ZakirPDF.analyzePdfLocally(file);
      saveState();
    }

    const container = $('summary-content-card');
    const summary = file.summary;
    const sourceBadge =
      summary.source === 'gemini'
        ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-cairo font-bold bg-duo-green/15 text-duo-green">تم التوليد عبر ${esc(summary.model || DEFAULT_MODEL)}</span>`
        : '<span class="px-2.5 py-1 rounded-full text-[11px] font-cairo font-bold bg-duo-orange/15 text-duo-orange">وضع التجربة / تحليل محلي</span>';

    if (ui.summaryTab === 'comprehensive') {
      const sections = summary.comprehensive || [];
      container.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 mb-5 pb-4 border-b border-[var(--border-color)]">
          <div>
            <h3 class="font-cairo font-extrabold text-xl">الملخص الشامل للملف</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">ملخص منظم بالعناوين الرئيسية ومربوط بأرقام الصفحات</p>
          </div>
          ${sourceBadge}
        </div>
        <div class="space-y-5">
          ${sections
            .map(
              (sec, idx) => `
            <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h4 class="font-cairo font-extrabold text-base sm:text-lg flex items-center gap-2.5">
                  <span class="w-7 h-7 rounded-lg bg-duo-blue/15 text-duo-blue flex items-center justify-center text-xs font-black shrink-0">${idx + 1}</span>
                  <span>${esc(sec.heading)}</span>
                </h4>
                ${sec.pageRange ? `<span class="px-2.5 py-1 rounded-full text-[11px] font-cairo font-bold bg-[var(--bg-surface)] border border-[var(--border-color)] text-[var(--text-muted)]">${esc(sec.pageRange)}</span>` : ''}
              </div>
              ${sec.overview ? `<p class="text-sm text-[var(--text-secondary)] leading-relaxed">${esc(sec.overview)}</p>` : ''}
              <ul class="space-y-2 pt-1">
                ${(sec.points || [])
                  .map(
                    (pt) => `
                  <li class="flex items-start gap-2.5 text-sm leading-relaxed">
                    <span class="w-2 h-2 rounded-full bg-duo-green mt-2 shrink-0"></span>
                    <span class="flex-1">${esc(typeof pt === 'string' ? pt : pt.text)}</span>
                    ${pt.page ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-cairo font-bold bg-duo-purple/10 text-duo-purple shrink-0">ص ${pt.page}</span>` : ''}
                  </li>`
                  )
                  .join('')}
              </ul>
            </div>`
            )
            .join('')}
        </div>
      `;
    } else if (ui.summaryTab === 'quick') {
      const points = (summary.quickPoints || []).slice(0, 15);
      const checked = new Set(file.checkedQuickPoints || []);
      const doneCount = checked.size;
      container.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-[var(--border-color)]">
          <div>
            <h3 class="font-cairo font-extrabold text-xl">ملخص سريع للمذاكرة ليلة الامتحان</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">علّم على كل نقطة تراجعها ليزداد تقدمك تلقائياً (${doneCount} / ${points.length})</p>
          </div>
          <div class="flex items-center gap-2">
            <span class="px-3 py-1 rounded-full text-xs font-cairo font-extrabold bg-duo-orange/15 text-duo-orange">${points.length} نقطة مركزة</span>
            ${sourceBadge}
          </div>
        </div>
        <div class="grid grid-cols-1 gap-2.5">
          ${points
            .map((pt, i) => {
              const isDone = checked.has(i);
              return `
                <label class="flex items-start gap-3 p-3.5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] cursor-pointer transition-all ${isDone ? 'quick-item-checked border-duo-green/40' : ''}">
                  <input type="checkbox" data-quick-idx="${i}" ${isDone ? 'checked' : ''} class="mt-1 w-4 h-4 accent-[#58cc02] cursor-pointer shrink-0" />
                  <span class="w-6 h-6 rounded-lg bg-duo-orange/15 text-duo-orange font-cairo font-extrabold text-xs flex items-center justify-center shrink-0">${i + 1}</span>
                  <span class="quick-item-text flex-1 text-sm leading-relaxed">${esc(typeof pt === 'string' ? pt : pt.text)}</span>
                  ${pt.page ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-cairo font-bold bg-[var(--bg-surface)] border border-[var(--border-color)] text-[var(--text-muted)] shrink-0">ص ${pt.page}</span>` : ''}
                </label>
              `;
            })
            .join('')}
        </div>
      `;

      container.querySelectorAll('[data-quick-idx]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const idx = Number(cb.getAttribute('data-quick-idx'));
          const set = new Set(file.checkedQuickPoints || []);
          if (cb.checked) set.add(idx);
          else set.delete(idx);
          file.checkedQuickPoints = [...set];
          recalculateFileProgress(file);
          saveState();
          renderWorkspaceHeader(file);
          renderSummaryPanel(file);
        });
      });
    } else if (ui.summaryTab === 'mindmap') {
      const mm = summary.mindMap || { title: file.name, branches: [] };
      container.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3 mb-5 pb-4 border-b border-[var(--border-color)]">
          <div>
            <h3 class="font-cairo font-extrabold text-xl">الخريطة الذهنية التفاعلية</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">اضغط على أي فرع رئيسي لإظهار أو إخفاء تفاصيله</p>
          </div>
          <div class="flex items-center gap-2">
            <button id="btn-mm-expand-all" type="button" class="px-3 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-cairo font-bold">فتح الكل</button>
            <button id="btn-mm-collapse-all" type="button" class="px-3 py-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-cairo font-bold">طي الكل</button>
          </div>
        </div>
        <div class="mindmap-wrapper">
          <div class="mm-root-node">
            <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><circle cx="12" cy="12" r="3"/><path d="M12 2v7M12 15v7M2 12h7M15 12h7"/></svg>
            <span>${esc(mm.title || file.name.replace(/\.pdf$/i, ''))}</span>
          </div>
          <div class="mm-branch-list">
            ${(mm.branches || [])
              .map((br, idx) => {
                const accent = MINDMAP_ACCENTS[idx % MINDMAP_ACCENTS.length];
                const isCollapsed = Boolean(ui.mindmapCollapsed[idx]);
                return `
                  <div class="mm-branch-item" style="--node-accent: ${accent};">
                    <div class="mm-node-card" data-mm-toggle="${idx}">
                      <div class="flex items-center gap-3 min-w-0">
                        <span class="w-3 h-3 rounded-full shrink-0" style="background: ${accent};"></span>
                        <span class="font-cairo font-bold text-sm sm:text-base">${esc(br.title)}</span>
                        ${br.page ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-cairo font-bold bg-[var(--bg-surface)] border border-[var(--border-color)] text-[var(--text-muted)] shrink-0">ص ${br.page}</span>` : ''}
                      </div>
                      <span class="mm-node-toggle">${isCollapsed ? '+' : '−'}</span>
                    </div>
                    ${
                      isCollapsed
                        ? ''
                        : `<div class="mm-children fade-in">
                            ${(br.children || [])
                              .map((child) => `<div class="mm-child-pill">${esc(child)}</div>`)
                              .join('')}
                          </div>`
                    }
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;

      container.querySelectorAll('[data-mm-toggle]').forEach((node) => {
        node.addEventListener('click', () => {
          const idx = Number(node.getAttribute('data-mm-toggle'));
          ui.mindmapCollapsed[idx] = !ui.mindmapCollapsed[idx];
          renderSummaryPanel(file);
        });
      });

      $('btn-mm-expand-all')?.addEventListener('click', () => {
        ui.mindmapCollapsed = {};
        renderSummaryPanel(file);
      });
      $('btn-mm-collapse-all')?.addEventListener('click', () => {
        (mm.branches || []).forEach((_, i) => {
          ui.mindmapCollapsed[i] = true;
        });
        renderSummaryPanel(file);
      });
    } else if (ui.summaryTab === 'glossary') {
      const terms = summary.glossary || [];
      const q = (ui.glossarySearch || '').trim().toLowerCase();
      const filtered = q
        ? terms.filter(
            (t) =>
              (t.term || '').toLowerCase().includes(q) ||
              (t.definition || '').toLowerCase().includes(q) ||
              (t.example || '').toLowerCase().includes(q)
          )
        : terms;

      container.innerHTML = `
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-[var(--border-color)]">
          <div>
            <h3 class="font-cairo font-extrabold text-xl">قاموس المصطلحات المهمة</h3>
            <p class="text-xs text-[var(--text-muted)] mt-0.5">جدول يجمع المصطلح وتعريفه ومثالاً حرفياً من الـ PDF</p>
          </div>
          <div class="relative w-full sm:w-64">
            <input id="input-glossary-search" type="text" value="${esc(ui.glossarySearch)}" placeholder="ابحث في المصطلحات..."
              class="w-full px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-card)] text-sm focus:outline-none focus:border-duo-blue" />
          </div>
        </div>
        ${
          filtered.length === 0
            ? '<div class="text-center py-8 text-sm text-[var(--text-muted)]">لا توجد مصطلحات مطابقة للبحث.</div>'
            : `<div class="overflow-x-auto rounded-xl border border-[var(--border-color)]">
                <table class="glossary-table">
                  <thead>
                    <tr>
                      <th style="width: 22%;">المصطلح</th>
                      <th style="width: 34%;">التعريف</th>
                      <th style="width: 36%;">مثال / اقتباس من الـ PDF</th>
                      <th style="width: 8%;">الصفحة</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filtered
                      .map(
                        (item) => `
                      <tr>
                        <td class="font-cairo font-extrabold text-duo-green">${esc(item.term)}</td>
                        <td>${esc(item.definition)}</td>
                        <td class="text-[var(--text-secondary)] italic">«${esc(item.example || '')}»</td>
                        <td><span class="px-2 py-0.5 rounded-md text-[11px] font-cairo font-bold bg-duo-purple/15 text-duo-purple whitespace-nowrap">ص ${item.page || 1}</span></td>
                      </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
      `;

      const searchEl = $('input-glossary-search');
      if (searchEl) {
        searchEl.addEventListener('input', (e) => {
          ui.glossarySearch = e.target.value;
          const pos = e.target.selectionStart;
          renderSummaryPanel(file);
          const refreshed = $('input-glossary-search');
          if (refreshed) {
            refreshed.focus();
            refreshed.setSelectionRange(pos, pos);
          }
        });
      }
    }
  }

  async function regenerateActiveSummary() {
    const file = getActiveFile();
    if (!file) return;
    renderSummarySkeleton();
    try {
      if (state.apiKey) {
        file.summary = await generateSummaryWithGemini(file);
        showToast(`تم إعادة توليد الملخص باستخدام ${file.summary.model || DEFAULT_MODEL}!`, 'success');
      } else {
        await new Promise((r) => setTimeout(r, 600));
        file.summary = window.ZakirPDF.analyzePdfLocally(file);
        showToast('تم تحديث الملخص بالتحليل المحلي (أضف API key لذكاء اصطناعي كامل).', 'info');
      }
      recalculateFileProgress(file);
      saveState();
      renderWorkspaceHeader(file);
      renderSummaryPanel(file);
    } catch (err) {
      showToast(err.message || 'حدث خطأ أثناء إعادة توليد الملخص', 'error');
      renderSummaryPanel(file);
    }
  }

  /* ==================== EXPORT SUMMARY AS PDF (NATIVE RTL PRINT) ==================== */
  function downloadSummaryAsPdf() {
    const file = getActiveFile();
    if (!file || !file.summary) {
      showToast('لا يوجد ملخص متاح للتصدير حالياً.', 'warning');
      return;
    }
    const s = file.summary;
    const title = file.name.replace(/\.pdf$/i, '');

    const htmlDoc = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <title>ملخص — ${esc(title)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;700;800&family=Tajawal:wght@400;500;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; }
    body {
      font-family: 'Tajawal', 'Cairo', sans-serif;
      color: #1a1a1a;
      background: #ffffff;
      margin: 0;
      padding: 28px 34px;
      line-height: 1.75;
    }
    h1, h2, h3 { font-family: 'Cairo', sans-serif; margin: 0 0 8px; }
    .header {
      border-bottom: 3px solid #58cc02;
      padding-bottom: 14px;
      margin-bottom: 24px;
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
    }
    .brand { color: #58cc02; font-weight: 800; font-size: 14px; }
    .section { margin-bottom: 24px; page-break-inside: avoid; }
    .card {
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 14px 16px;
      margin-bottom: 12px;
      background: #f9fafb;
      page-break-inside: avoid;
    }
    .badge {
      display: inline-block;
      font-size: 11px;
      font-weight: 700;
      color: #0284c7;
      background: #e0f2fe;
      padding: 2px 8px;
      border-radius: 99px;
      margin-right: 6px;
    }
    ul, ol { margin: 8px 0 0; padding-right: 22px; }
    li { margin-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: right; vertical-align: top; }
    th { background: #f1f5f9; font-family: 'Cairo', sans-serif; }
    .footer { margin-top: 28px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 10px; }
    @media print {
      body { padding: 14px 18px; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">ذاكر بذكاء | Zakir</div>
      <h1>${esc(title)}</h1>
      <div style="font-size:12px;color:#64748b;">عدد الصفحات: ${file.totalPages} • تاريخ التصدير: ${esc(new Date().toLocaleDateString('ar-EG'))}</div>
    </div>
    <div style="font-size:12px;color:#334155;font-weight:700;">ملخص مذاكرة منظم</div>
  </div>

  <div class="section">
    <h2>أولاً: الملخص الشامل</h2>
    ${(s.comprehensive || [])
      .map(
        (sec, i) => `
      <div class="card">
        <h3>${i + 1}. ${esc(sec.heading)} ${sec.pageRange ? `<span class="badge">${esc(sec.pageRange)}</span>` : ''}</h3>
        ${sec.overview ? `<p style="margin:6px 0;">${esc(sec.overview)}</p>` : ''}
        <ul>
          ${(sec.points || [])
            .map(
              (pt) => `<li>${esc(typeof pt === 'string' ? pt : pt.text)} ${pt.page ? `<span class="badge">ص ${pt.page}</span>` : ''}</li>`
            )
            .join('')}
        </ul>
      </div>`
      )
      .join('')}
  </div>

  <div class="section">
    <h2>ثانياً: ملخص سريع ليلة الامتحان</h2>
    <div class="card">
      <ol>
        ${(s.quickPoints || [])
          .slice(0, 15)
          .map(
            (pt) => `<li>${esc(typeof pt === 'string' ? pt : pt.text)} ${pt.page ? `<span class="badge">ص ${pt.page}</span>` : ''}</li>`
          )
          .join('')}
      </ol>
    </div>
  </div>

  <div class="section">
    <h2>ثالثاً: خريطة المفاهيم الرئيسية</h2>
    ${((s.mindMap && s.mindMap.branches) || [])
      .map(
        (br) => `
      <div class="card">
        <h3>• ${esc(br.title)} ${br.page ? `<span class="badge">ص ${br.page}</span>` : ''}</h3>
        <ul>${(br.children || []).map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      </div>`
      )
      .join('')}
  </div>

  <div class="section">
    <h2>رابعاً: المصطلحات المهمة</h2>
    <table>
      <thead>
        <tr>
          <th style="width:20%;">المصطلح</th>
          <th style="width:35%;">التعريف</th>
          <th style="width:37%;">مثال من الـ PDF</th>
          <th style="width:8%;">ص</th>
        </tr>
      </thead>
      <tbody>
        ${(s.glossary || [])
          .map(
            (g) => `
          <tr>
            <td><strong>${esc(g.term)}</strong></td>
            <td>${esc(g.definition)}</td>
            <td>«${esc(g.example || '')}»</td>
            <td>${g.page || 1}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>
  </div>

  <div class="footer">تم إنشاء هذا الملخص بواسطة منصة ذاكر بذكاء | Zakir</div>
  <script>
    window.addEventListener('load', () => {
      setTimeout(() => { window.print(); }, 450);
    });
  </script>
</body>
</html>`;

    const printWin = window.open('', '_blank');
    if (!printWin) {
      showToast('من فضلك اسمح بالنوافذ المنبثقة (Pop-ups) لتصدير الملخص كـ PDF.', 'warning');
      return;
    }
    printWin.document.open();
    printWin.document.write(htmlDoc);
    printWin.document.close();
  }

  /* ==================== FAVORITES & HISTORY PANELS ==================== */
  function isQuestionFavorited(fileId, questionText) {
    return state.favorites.some(
      (f) => f.fileId === fileId && f.question === questionText
    );
  }

  function toggleFavoriteQuestion(fileId, qObj) {
    const file = state.files.find((f) => f.id === fileId);
    const existingIdx = state.favorites.findIndex(
      (f) => f.fileId === fileId && f.question === qObj.question
    );

    let added = false;
    if (existingIdx !== -1) {
      state.favorites.splice(existingIdx, 1);
      showToast('تمت إزالة السؤال من المفضلة', 'info');
    } else {
      state.favorites.unshift({
        id: `fav_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fileId,
        fileName: file ? file.name.replace(/\.pdf$/i, '') : 'ملف دراسي',
        question: qObj.question,
        type: qObj.type,
        difficulty: qObj.difficulty,
        chapter: qObj.chapter || '',
        options: qObj.options || [],
        correctAnswer: qObj.correctAnswer,
        explanation: qObj.explanation || '',
        quote: qObj.quote || '',
        page: qObj.page || 1,
        savedAt: Date.now(),
      });
      added = true;
      showToast('تمت إضافة السؤال للمفضلة للمراجعة ⭐', 'success');
    }

    saveState();
    updateAiStatusUI();
    if (file && ui.activeFileId === fileId) {
      renderWorkspaceHeader(file);
    }
    return added;
  }

  function renderFavoritesListHtml(favList, emptyMsg) {
    if (!favList || favList.length === 0) {
      return `
        <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-10 text-center">
          <div class="text-4xl mb-2">⭐</div>
          <h4 class="font-cairo font-bold text-base mb-1">${esc(emptyMsg)}</h4>
          <p class="text-xs text-[var(--text-muted)]">أثناء حل أي اختبار، اضغط على زر «أضف للمفضلة للمراجعة» لحفظ الأسئلة الصعبة هنا.</p>
        </div>
      `;
    }
    return favList
      .map(
        (fv) => `
      <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4 space-y-2.5">
        <div class="flex items-start justify-between gap-3">
          <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-cairo font-bold">
            <span class="px-2 py-0.5 rounded-md bg-duo-yellow/15 text-duo-yellow">${esc(fv.fileName)}</span>
            <span class="px-2 py-0.5 rounded-md bg-duo-purple/15 text-duo-purple">صفحة ${fv.page || 1}</span>
          </div>
          <button type="button" data-remove-fav="${esc(fv.id)}" class="text-xs font-cairo font-bold text-duo-red hover:underline shrink-0">إزالة</button>
        </div>
        <h4 class="font-cairo font-bold text-sm sm:text-base leading-relaxed">${esc(fv.question)}</h4>
        <div class="text-xs sm:text-sm text-duo-green font-cairo font-bold">الإجابة الصحيحة: ${esc(fv.correctAnswer)}</div>
        ${fv.explanation ? `<p class="text-xs text-[var(--text-secondary)] leading-relaxed">${esc(fv.explanation)}</p>` : ''}
        ${fv.quote ? `<blockquote class="text-xs italic text-[var(--text-muted)] border-r-2 border-duo-purple pr-3">«${esc(fv.quote)}»</blockquote>` : ''}
      </div>
    `
      )
      .join('');
  }

  function renderWorkspaceFavorites(file) {
    const favs = state.favorites.filter((f) => f.fileId === file.id);
    const panel = $('ws-panel-favorites');
    panel.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3 mb-2">
        <h3 class="font-cairo font-extrabold text-xl">الأسئلة المفضلة لهذا الملف (${favs.length})</h3>
        ${
          favs.length > 0
            ? `<button id="btn-ws-quiz-favs" type="button" class="duo-btn duo-btn-orange px-4 py-2 rounded-xl font-cairo font-bold text-xs text-white">اختبر نفسي في المفضلة</button>`
            : ''
        }
      </div>
      <div class="space-y-3">
        ${renderFavoritesListHtml(favs, 'لا توجد أسئلة مفضلة لهذا الملف بعد')}
      </div>
    `;

    panel.querySelectorAll('[data-remove-fav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-remove-fav');
        state.favorites = state.favorites.filter((x) => x.id !== id);
        saveState();
        updateAiStatusUI();
        renderWorkspaceHeader(file);
        renderWorkspaceFavorites(file);
      });
    });

    $('btn-ws-quiz-favs')?.addEventListener('click', () => {
      startQuizSession(
        file,
        favs.map((fv, i) => ({ ...fv, id: `fq_${i}_${Date.now()}` })),
        'مراجعة المفضلة'
      );
    });
  }

  function renderAllFavoritesModal() {
    const container = $('modal-favorites-list');
    container.innerHTML = renderFavoritesListHtml(
      state.favorites,
      'لا توجد أسئلة مفضلة محفوظة حتى الآن'
    );
    $('btn-quiz-all-favorites').classList.toggle('hidden', state.favorites.length === 0);

    container.querySelectorAll('[data-remove-fav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-remove-fav');
        state.favorites = state.favorites.filter((x) => x.id !== id);
        saveState();
        updateAiStatusUI();
        renderAllFavoritesModal();
        renderDashboard();
      });
    });
  }

  function renderWorkspaceHistory(file) {
    const history = [...(file.history || [])].sort((a, b) => (b.date || 0) - (a.date || 0));
    const stats = calcFileStats(file);
    const panel = $('ws-panel-history');

    if (history.length === 0) {
      panel.innerHTML = `
        <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-10 text-center">
          <h4 class="font-cairo font-bold text-lg mb-1">لا توجد اختبارات مكتملة لهذا الملف بعد</h4>
          <p class="text-sm text-[var(--text-muted)] mb-5">ابدأ أول اختبار الآن لتتبع تطور درجاتك بمرور الوقت.</p>
          <button id="btn-hist-start-quiz" type="button" class="duo-btn duo-btn-green px-5 py-2.5 rounded-xl font-cairo font-bold text-sm text-white">اذهب لمولد الاختبار</button>
        </div>
      `;
      $('btn-hist-start-quiz')?.addEventListener('click', () => switchWorkspaceMode('quiz-builder'));
      return;
    }

    const recentAsc = [...history].slice(0, 12).reverse();
    const chartBars = recentAsc
      .map((h, i) => {
        const color = h.score >= 85 ? '#58cc02' : h.score >= 65 ? '#1cb0f6' : '#ff9600';
        const barH = Math.max(8, h.score);
        return `
          <div class="flex flex-col items-center gap-1.5 flex-1 min-w-[34px]">
            <span class="text-[11px] font-cairo font-extrabold" style="color:${color}">${h.score}%</span>
            <div class="w-full h-28 rounded-xl bg-[var(--bg-card)] flex items-end p-1">
              <div class="w-full rounded-lg transition-all duration-500" style="height:${barH}%; background:${color};"></div>
            </div>
            <span class="text-[10px] text-[var(--text-muted)]">#${i + 1}</span>
          </div>
        `;
      })
      .join('');

    panel.innerHTML = `
      <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4">
          <div class="text-xs text-[var(--text-muted)]">أفضل درجة</div>
          <div class="font-cairo font-black text-3xl text-duo-green mt-1">${stats.bestScore}%</div>
        </div>
        <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4">
          <div class="text-xs text-[var(--text-muted)]">متوسط الدرجات</div>
          <div class="font-cairo font-black text-3xl text-duo-blue mt-1">${stats.avgScore}%</div>
        </div>
        <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4">
          <div class="text-xs text-[var(--text-muted)]">إجمالي المحاولات</div>
          <div class="font-cairo font-black text-3xl text-duo-purple mt-1">${stats.attempts}</div>
        </div>
      </div>

      <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5">
        <h4 class="font-cairo font-extrabold text-base mb-4">تطور الدرجات عبر المحاولات</h4>
        <div class="flex items-end gap-2.5 overflow-x-auto pb-1">${chartBars}</div>
      </div>

      <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 overflow-x-auto">
        <h4 class="font-cairo font-extrabold text-base mb-3">سجل الاختبارات التفصيلي</h4>
        <table class="glossary-table">
          <thead>
            <tr>
              <th>التاريخ</th>
              <th>الدرجة</th>
              <th>صحيحة / خاطئة / متخطاة</th>
              <th>الوقت</th>
              <th>الصعوبة</th>
            </tr>
          </thead>
          <tbody>
            ${history
              .map((h) => {
                const gradeCls =
                  h.score >= 85
                    ? 'bg-duo-green/15 text-duo-green'
                    : h.score >= 65
                      ? 'bg-duo-blue/15 text-duo-blue'
                      : 'bg-duo-orange/15 text-duo-orange';
                const diffLabels = { easy: 'سهل', medium: 'متوسط', hard: 'صعب', mixed: 'مختلط' };
                return `
                  <tr>
                    <td class="text-xs">${esc(formatDateAr(h.date))}</td>
                    <td><span class="px-2.5 py-0.5 rounded-full text-xs font-cairo font-extrabold ${gradeCls}">${h.score}%</span></td>
                    <td class="text-xs font-cairo font-bold">
                      <span class="text-duo-green">${h.correct}</span> /
                      <span class="text-duo-red">${h.wrong}</span> /
                      <span class="text-duo-orange">${h.skipped}</span>
                    </td>
                    <td class="text-xs tabular-nums">${formatDuration(h.durationSec)}</td>
                    <td class="text-xs">${diffLabels[h.difficulty] || 'مختلط'}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  /* ==================== QUIZ BUILDER ==================== */
  function updateQuizBuilderPreview() {
    const c = ui.quizConfig;
    const diffLabel = { easy: 'سهل', medium: 'متوسط', hard: 'صعب', mixed: 'مختلط' }[c.difficulty];
    const typeLabel = { mcq: 'اختيارات متعددة', tf: 'صح وخطأ', fill: 'أكمل الفراغ', mixed: 'مختلط' }[c.type];
    let focusLabel = 'كل الملف';
    if (c.focus === 'chapter') {
      const file = getActiveFile();
      const ch = file?.chapters?.find((x) => x.id === c.chapterId);
      focusLabel = ch ? ch.title : 'فصل معين';
    } else if (c.focus === 'hard') {
      focusLabel = 'النقاط الصعبة فقط';
    }

    $('qb-chapter-wrap').classList.toggle('hidden', c.focus !== 'chapter');
    $('qb-summary-preview').textContent = `${c.count} أسئلة • ${diffLabel} • ${typeLabel} • ${focusLabel}`;
  }

  async function handleStartQuizClick() {
    const file = getActiveFile();
    if (!file) return;

    const btn = $('btn-start-quiz');
    const loader = $('quiz-loading-state');
    btn.disabled = true;
    loader.classList.remove('hidden');

    try {
      let questions = [];
      if (state.apiKey) {
        $('quiz-loading-title').textContent = `جاري توليد الأسئلة عبر ${SUPPORTED_MODELS.includes(state.model) ? state.model : DEFAULT_MODEL}...`;
        $('quiz-loading-sub').textContent = 'الالتزام الحصري بمحتوى الـ PDF واستخراج الاقتباس الحرفي ورقم الصفحة';
        questions = await generateQuizWithGemini(file, ui.quizConfig);
      } else {
        $('quiz-loading-title').textContent = 'جاري تجهيز الاختبار من محتوى الملف...';
        $('quiz-loading-sub').textContent = 'وضع التجربة النشط — أضف Gemini API لتوليد أسئلة أعمق';
        await new Promise((r) => setTimeout(r, 550));
        questions = window.ZakirPDF.generateLocalQuiz(file, ui.quizConfig);
      }

      if (!questions || questions.length === 0) {
        throw new Error('لم نتمكن من استخراج أسئلة كافية من هذا الملف. تأكد أن الملف يحتوي على نص مقروء.');
      }

      startQuizSession(file, questions, 'اختبار مخصص', { ...ui.quizConfig });
    } catch (err) {
      showToast(err.message || 'حدث خطأ أثناء إنشاء الاختبار', 'error');
    } finally {
      btn.disabled = false;
      loader.classList.add('hidden');
    }
  }

  /* ==================== QUIZ ENGINE ==================== */
  function startQuizSession(file, questions, modeLabel = 'اختبار مخصص', configMeta = null) {
    stopQuizTimers();
    ui.quizSession = {
      fileId: file.id,
      fileName: file.name,
      modeLabel,
      configMeta: configMeta || { ...ui.quizConfig },
      questions,
      index: 0,
      answers: [], // { question, userAnswer, status: 'correct'|'wrong'|'skipped', timeSpentSec }
      qTimeLeft: QUESTION_TIME_SEC,
      totalElapsedSec: 0,
      answeredCurrent: false,
      startedAt: Date.now(),
    };

    $('quiz-mode-pill').textContent = modeLabel;
    $('quiz-total-timer').textContent = '00:00';
    showView('quiz');
    renderCurrentQuestion();

    // Total elapsed timer
    ui.totalTimerId = setInterval(() => {
      if (!ui.quizSession) return;
      ui.quizSession.totalElapsedSec++;
      $('quiz-total-timer').textContent = formatDuration(ui.quizSession.totalElapsedSec);
    }, 1000);
  }

  function startQuestionCountdown() {
    if (ui.qTimerId) {
      clearInterval(ui.qTimerId);
      ui.qTimerId = null;
    }
    const qs = ui.quizSession;
    if (!qs) return;
    qs.qTimeLeft = QUESTION_TIME_SEC;
    const timerEl = $('quiz-q-timer');
    const wrapEl = $('quiz-q-timer-wrap');
    timerEl.textContent = qs.qTimeLeft;
    wrapEl.classList.remove('timer-danger');

    ui.qTimerId = setInterval(() => {
      if (!ui.quizSession || ui.quizSession.answeredCurrent) return;
      ui.quizSession.qTimeLeft--;
      timerEl.textContent = Math.max(0, ui.quizSession.qTimeLeft);
      if (ui.quizSession.qTimeLeft <= 10) {
        wrapEl.classList.add('timer-danger');
      }
      if (ui.quizSession.qTimeLeft <= 0) {
        clearInterval(ui.qTimerId);
        ui.qTimerId = null;
        handleTimeoutSkip();
      }
    }, 1000);
  }

  function renderCurrentQuestion() {
    const qs = ui.quizSession;
    if (!qs) return;
    const q = qs.questions[qs.index];
    if (!q) {
      finishQuizSession();
      return;
    }

    qs.answeredCurrent = false;
    const total = qs.questions.length;
    const num = qs.index + 1;
    const pct = Math.round((num / total) * 100);

    $('quiz-progress-label').textContent = `سؤال ${num} من ${total}`;
    $('quiz-progress-bar').style.width = `${pct}%`;

    const typeLabels = { mcq: 'اختيارات متعددة', tf: 'صح وخطأ', fill: 'أكمل الفراغ' };
    const diffLabels = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };
    const diffClasses = {
      easy: 'bg-duo-green/15 text-duo-green',
      medium: 'bg-duo-orange/15 text-duo-orange',
      hard: 'bg-duo-red/15 text-duo-red',
    };

    $('q-type-badge').textContent = typeLabels[q.type] || 'سؤال';
    $('q-diff-badge').textContent = diffLabels[q.difficulty] || 'متوسط';
    $('q-diff-badge').className = `px-2.5 py-1 rounded-lg text-[11px] font-cairo font-bold ${diffClasses[q.difficulty] || diffClasses.medium}`;
    $('q-chapter-badge').textContent = q.chapter || `صفحة ${q.page || 1}`;
    $('q-text').innerHTML = esc(q.question).replace(/\n/g, '<br/>');

    updateFavoriteButtonsUI(q);

    // Reset feedback & buttons
    $('q-feedback-panel').classList.add('hidden');
    $('btn-q-next').classList.add('hidden');
    $('btn-q-skip').classList.remove('hidden');
    $('btn-q-submit-fill').classList.add('hidden');

    const area = $('q-answer-area');

    if (q.type === 'mcq') {
      const keys = ['أ', 'ب', 'ج', 'د'];
      area.innerHTML = (q.options || [])
        .map(
          (opt, i) => `
        <button type="button" class="quiz-option" data-opt-idx="${i}">
          <span class="quiz-option-key">${keys[i] || i + 1}</span>
          <span class="font-cairo font-semibold text-sm sm:text-base flex-1 leading-snug">${esc(opt)}</span>
        </button>`
        )
        .join('');
      area.querySelectorAll('.quiz-option').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.getAttribute('data-opt-idx'));
          submitAnswer(q.options[idx]);
        });
      });
    } else if (q.type === 'tf') {
      area.innerHTML = `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <button type="button" class="quiz-option justify-center py-6" data-tf="صح">
            <span class="w-10 h-10 rounded-xl bg-duo-green/15 text-duo-green flex items-center justify-center font-black text-xl">✓</span>
            <span class="font-cairo font-extrabold text-lg">صح</span>
          </button>
          <button type="button" class="quiz-option justify-center py-6" data-tf="خطأ">
            <span class="w-10 h-10 rounded-xl bg-duo-red/15 text-duo-red flex items-center justify-center font-black text-xl">✕</span>
            <span class="font-cairo font-extrabold text-lg">خطأ</span>
          </button>
        </div>
      `;
      area.querySelectorAll('[data-tf]').forEach((btn) => {
        btn.addEventListener('click', () => submitAnswer(btn.getAttribute('data-tf')));
      });
    } else if (q.type === 'fill') {
      area.innerHTML = `
        <div class="space-y-2">
          <label class="block text-xs font-cairo font-bold text-[var(--text-muted)]">اكتب الكلمة أو الإجابة الصحيحة:</label>
          <input id="input-fill-answer" type="text" placeholder="اكتب إجابتك هنا..."
            class="w-full px-4 py-4 rounded-2xl border-2 border-[var(--border-color)] bg-[var(--bg-card)] font-cairo font-bold text-base focus:outline-none focus:border-duo-blue transition-colors" />
        </div>
      `;
      $('btn-q-submit-fill').classList.remove('hidden');
      const input = $('input-fill-answer');
      setTimeout(() => input?.focus(), 60);
      input?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !qs.answeredCurrent) {
          e.preventDefault();
          submitAnswer(input.value);
        }
      });
    }

    startQuestionCountdown();
  }

  function updateFavoriteButtonsUI(q) {
    const qs = ui.quizSession;
    if (!qs || !q) return;
    const saved = isQuestionFavorited(qs.fileId, q.question);

    const topBtn = $('btn-q-fav-top');
    const fbBtn = $('btn-fb-favorite');
    const fbText = $('btn-fb-favorite-text');

    if (saved) {
      topBtn.className =
        'px-2.5 py-1 rounded-lg border border-duo-yellow/50 bg-duo-yellow/15 text-duo-yellow text-xs font-cairo font-bold flex items-center gap-1.5 transition-colors';
      topBtn.querySelector('span').textContent = 'محفوظ للمراجعة';
      fbBtn.className =
        'px-3.5 py-2 rounded-xl border border-duo-yellow/50 bg-duo-yellow/15 text-duo-yellow text-xs font-cairo font-bold flex items-center gap-1.5 transition-all';
      fbText.textContent = 'محفوظ في المفضلة ★';
    } else {
      topBtn.className =
        'px-2.5 py-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-xs font-cairo font-bold flex items-center gap-1.5 transition-colors';
      topBtn.querySelector('span').textContent = 'حفظ للمراجعة';
      fbBtn.className =
        'px-3.5 py-2 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] hover:border-duo-yellow text-xs font-cairo font-bold flex items-center gap-1.5 transition-all';
      fbText.textContent = 'أضف للمفضلة للمراجعة';
    }
  }

  function submitAnswer(userAnswer) {
    const qs = ui.quizSession;
    if (!qs || qs.answeredCurrent) return;
    const q = qs.questions[qs.index];

    if (q.type === 'fill' && !String(userAnswer || '').trim()) {
      showToast('اكتب إجابتك أولاً أو اضغط تخطي.', 'warning');
      return;
    }

    if (ui.qTimerId) {
      clearInterval(ui.qTimerId);
      ui.qTimerId = null;
    }
    $('quiz-q-timer-wrap').classList.remove('timer-danger');
    qs.answeredCurrent = true;

    let isCorrect = false;
    if (q.type === 'fill') {
      isCorrect = isFillAnswerCorrect(userAnswer, q.correctAnswer);
    } else {
      isCorrect = String(userAnswer).trim() === String(q.correctAnswer).trim();
    }

    const timeSpentSec = QUESTION_TIME_SEC - Math.max(0, qs.qTimeLeft);
    qs.answers.push({
      question: q,
      userAnswer: String(userAnswer).trim(),
      status: isCorrect ? 'correct' : 'wrong',
      timeSpentSec,
    });

    // Visually highlight chosen answer
    if (q.type === 'mcq' || q.type === 'tf') {
      $('q-answer-area')
        .querySelectorAll('.quiz-option')
        .forEach((btn) => {
          btn.disabled = true;
          const val =
            q.type === 'tf'
              ? btn.getAttribute('data-tf')
              : q.options[Number(btn.getAttribute('data-opt-idx'))];

          if (val === q.correctAnswer) {
            btn.classList.add(isCorrect && val === userAnswer ? 'selected-correct' : 'reveal-correct');
          } else if (val === userAnswer && !isCorrect) {
            btn.classList.add('selected-wrong');
          }
        });
    } else {
      const inp = $('input-fill-answer');
      if (inp) {
        inp.disabled = true;
        inp.classList.add(
          isCorrect ? 'border-duo-green' : 'border-duo-red'
        );
      }
      $('btn-q-submit-fill').classList.add('hidden');
    }

    showFeedbackPanel(q, isCorrect ? 'correct' : 'wrong', userAnswer);
  }

  function handleTimeoutSkip() {
    const qs = ui.quizSession;
    if (!qs || qs.answeredCurrent) return;
    const q = qs.questions[qs.index];
    qs.answeredCurrent = true;
    qs.answers.push({
      question: q,
      userAnswer: '',
      status: 'skipped',
      timeSpentSec: QUESTION_TIME_SEC,
    });

    // Disable inputs & reveal correct
    $('q-answer-area')
      .querySelectorAll('.quiz-option')
      .forEach((btn) => {
        btn.disabled = true;
        const val =
          q.type === 'tf'
            ? btn.getAttribute('data-tf')
            : q.options[Number(btn.getAttribute('data-opt-idx'))];
        if (val === q.correctAnswer) btn.classList.add('reveal-correct');
      });
    const inp = $('input-fill-answer');
    if (inp) inp.disabled = true;
    $('btn-q-submit-fill').classList.add('hidden');

    showFeedbackPanel(q, 'timeout', '');
    showToast('انتهى وقت السؤال (60 ثانية) — راجع الإجابة الصحيحة بالأسفل.', 'warning');
  }

  function skipCurrentQuestion() {
    const qs = ui.quizSession;
    if (!qs || qs.answeredCurrent) return;
    if (ui.qTimerId) {
      clearInterval(ui.qTimerId);
      ui.qTimerId = null;
    }
    const q = qs.questions[qs.index];
    qs.answers.push({
      question: q,
      userAnswer: '',
      status: 'skipped',
      timeSpentSec: QUESTION_TIME_SEC - Math.max(0, qs.qTimeLeft),
    });
    goToNextQuestion();
  }

  function showFeedbackPanel(q, status) {
    const panel = $('q-feedback-panel');
    const icon = $('fb-icon');
    const title = $('fb-title');
    const sub = $('fb-subtitle');

    panel.classList.remove('hidden', 'border-duo-green/40', 'bg-duo-green/10', 'border-duo-red/40', 'bg-duo-red/10', 'border-duo-orange/40', 'bg-duo-orange/10');

    if (status === 'correct') {
      panel.classList.add('border-duo-green/40', 'bg-duo-green/10');
      icon.className = 'w-9 h-9 rounded-xl bg-duo-green text-white flex items-center justify-center font-black text-lg shrink-0';
      icon.textContent = '✓';
      title.className = 'font-cairo font-extrabold text-base sm:text-lg text-duo-green';
      title.textContent = 'إجابة صحيحة! أحسنت يا بطل';
      sub.textContent = 'إجابتك مطابقة تماماً لما ورد في الملف';
    } else if (status === 'timeout') {
      panel.classList.add('border-duo-orange/40', 'bg-duo-orange/10');
      icon.className = 'w-9 h-9 rounded-xl bg-duo-orange text-white flex items-center justify-center font-black text-lg shrink-0';
      icon.textContent = '⏱';
      title.className = 'font-cairo font-extrabold text-base sm:text-lg text-duo-orange';
      title.textContent = 'انتهى الوقت!';
      sub.textContent = `الإجابة الصحيحة: ${q.correctAnswer}`;
    } else {
      panel.classList.add('border-duo-red/40', 'bg-duo-red/10');
      icon.className = 'w-9 h-9 rounded-xl bg-duo-red text-white flex items-center justify-center font-black text-lg shrink-0';
      icon.textContent = '✕';
      title.className = 'font-cairo font-extrabold text-base sm:text-lg text-duo-red';
      title.textContent = 'إجابة غير صحيحة — تعلّم منها!';
      sub.textContent = `الإجابة الصحيحة: ${q.correctAnswer}`;
    }

    $('fb-explanation').textContent = q.explanation || 'الإجابة مأخوذة مباشرة من محتوى الملف.';
    $('fb-quote').textContent = q.quote ? `«${q.quote}»` : 'راجع النص المرتبط بهذا السؤال في الصفحة المحددة.';
    $('fb-page-badge').textContent = `صفحة ${q.page || 1}`;
    updateFavoriteButtonsUI(q);

    $('btn-q-skip').classList.add('hidden');
    const nextBtn = $('btn-q-next');
    const isLast = ui.quizSession.index + 1 >= ui.quizSession.questions.length;
    nextBtn.querySelector('span').textContent = isLast ? 'عرض النتيجة النهائية' : 'السؤال التالي';
    nextBtn.classList.remove('hidden');

    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function goToNextQuestion() {
    const qs = ui.quizSession;
    if (!qs) return;
    if (qs.index + 1 >= qs.questions.length) {
      finishQuizSession();
    } else {
      qs.index++;
      renderCurrentQuestion();
    }
  }

  function finishQuizSession() {
    const qs = ui.quizSession;
    if (!qs) return;
    stopQuizTimers();

    // Mark any remaining unanswered questions as skipped
    while (qs.answers.length < qs.questions.length) {
      const q = qs.questions[qs.answers.length];
      qs.answers.push({
        question: q,
        userAnswer: '',
        status: 'skipped',
        timeSpentSec: 0,
      });
    }

    const total = qs.questions.length;
    const correct = qs.answers.filter((a) => a.status === 'correct').length;
    const wrong = qs.answers.filter((a) => a.status === 'wrong').length;
    const skipped = qs.answers.filter((a) => a.status === 'skipped').length;
    const score = total > 0 ? Math.round((correct / total) * 100) : 0;
    const wrongItems = qs.answers.filter((a) => a.status !== 'correct');

    const file = state.files.find((f) => f.id === qs.fileId);
    if (file) {
      if (!Array.isArray(file.history)) file.history = [];
      file.history.push({
        id: `h_${Date.now()}`,
        date: Date.now(),
        score,
        correct,
        wrong,
        skipped,
        total,
        durationSec: qs.totalElapsedSec,
        difficulty: qs.configMeta?.difficulty || 'mixed',
        type: qs.configMeta?.type || 'mixed',
        focus: qs.configMeta?.focus || 'all',
      });
      file.lastStudied = Date.now();
      recalculateFileProgress(file);
      saveState();
    }

    ui.lastResults = {
      fileId: qs.fileId,
      fileName: qs.fileName,
      questions: qs.questions,
      answers: qs.answers,
      wrongItems,
      score,
      correct,
      wrong,
      skipped,
      total,
      durationSec: qs.totalElapsedSec,
      modeLabel: qs.modeLabel,
      configMeta: qs.configMeta,
    };

    ui.quizSession = null;
    renderResultsView();
    showView('results');
  }

  /* ==================== RESULTS & ANALYTICS ==================== */
  function renderResultsView() {
    const r = ui.lastResults;
    if (!r) return;

    const ring = $('res-progress-ring');
    const circumference = 2 * Math.PI * 52; // 326.73
    const offset = circumference - (r.score / 100) * circumference;

    let gradeText = 'محتاج مراجعة';
    let gradeBadgeClass = 'bg-duo-orange/15 text-duo-orange border border-duo-orange/30';
    let strokeColor = '#ff9600';
    let headline = 'بداية جيدة! ركّز على مراجعة الأخطاء';
    if (r.score >= 85) {
      gradeText = 'ممتاز';
      gradeBadgeClass = 'bg-duo-green/15 text-duo-green border border-duo-green/30';
      strokeColor = '#58cc02';
      headline = 'مذهل! أتقنت المحتوى بجدارة';
    } else if (r.score >= 65) {
      gradeText = 'جيد جداً';
      gradeBadgeClass = 'bg-duo-blue/15 text-duo-blue border border-duo-blue/30';
      strokeColor = '#1cb0f6';
      headline = 'أداء رائع! خطوة بسيطة للكمال';
    }

    $('res-grade-badge').className = `inline-flex items-center gap-2 px-4 py-1.5 rounded-full font-cairo font-extrabold text-sm ${gradeBadgeClass}`;
    $('res-grade-badge').textContent = `التقدير: ${gradeText}`;
    $('res-headline').textContent = headline;
    $('res-subtext').textContent = `ملف: ${r.fileName.replace(/\.pdf$/i, '')} • تم حفظ النتيجة تلقائياً في سجل درجاتك.`;

    $('res-score-percent').textContent = `${r.score}%`;
    $('res-score-fraction').textContent = `${r.correct} / ${r.total}`;
    $('res-correct-count').textContent = r.correct;
    $('res-wrong-count').textContent = r.wrong;
    $('res-skipped-count').textContent = r.skipped;
    $('res-total-time').textContent = formatDuration(r.durationSec);

    // Trigger smooth circular ring animation
    ring.setAttribute('stroke', strokeColor);
    ring.style.strokeDasharray = circumference;
    ring.style.strokeDashoffset = circumference;
    requestAnimationFrame(() => {
      setTimeout(() => {
        ring.style.strokeDashoffset = offset;
      }, 60);
    });

    // File stats
    const file = state.files.find((f) => f.id === r.fileId);
    if (file) {
      const stats = calcFileStats(file);
      $('res-best-score').textContent = `${stats.bestScore ?? r.score}%`;
      $('res-avg-score').textContent = `${stats.avgScore ?? r.score}%`;
      $('res-attempts-count').textContent = stats.attempts;
    }

    // Wrong review button visibility
    $('btn-res-review-wrong').classList.toggle('hidden', r.wrongItems.length === 0);

    // Detailed list of wrong & skipped answers
    const listEl = $('res-wrong-list');
    if (r.wrongItems.length === 0) {
      listEl.innerHTML = `
        <div class="rounded-xl bg-duo-green/10 border border-duo-green/30 p-6 text-center">
          <div class="text-3xl mb-2">🎉</div>
          <p class="font-cairo font-extrabold text-duo-green text-base">علامة كاملة بدون أي خطأ!</p>
          <p class="text-xs text-[var(--text-secondary)] mt-1">أجبت على جميع الأسئلة بشكل صحيح تماماً.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = r.wrongItems
      .map((item, idx) => {
        const q = item.question;
        const isFav = isQuestionFavorited(r.fileId, q.question);
        const statusBadge =
          item.status === 'skipped'
            ? '<span class="px-2 py-0.5 rounded-md text-[11px] font-cairo font-bold bg-duo-orange/15 text-duo-orange">تم تخطيه</span>'
            : '<span class="px-2 py-0.5 rounded-md text-[11px] font-cairo font-bold bg-duo-red/15 text-duo-red">إجابة خاطئة</span>';
        return `
          <div class="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-card)] p-4 sm:p-5 space-y-3">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-center gap-2">
                ${statusBadge}
                <span class="px-2 py-0.5 rounded-md text-[11px] font-cairo font-bold bg-duo-purple/15 text-duo-purple">صفحة ${q.page || 1}</span>
              </div>
              <button type="button" data-res-fav="${idx}" class="px-3 py-1 rounded-lg border text-[11px] font-cairo font-bold transition-colors ${
                isFav
                  ? 'border-duo-yellow/50 bg-duo-yellow/15 text-duo-yellow'
                  : 'border-[var(--border-color)] bg-[var(--bg-surface)] hover:border-duo-yellow'
              }">
                ${isFav ? 'محفوظ في المفضلة ★' : 'أضف للمفضلة ☆'}
              </button>
            </div>
            <h4 class="font-cairo font-bold text-sm sm:text-base leading-relaxed">${esc(q.question)}</h4>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              ${
                item.userAnswer
                  ? `<div class="rounded-lg bg-duo-red/10 border border-duo-red/25 px-3 py-2 text-duo-red font-cairo font-bold">إجابتك: ${esc(item.userAnswer)}</div>`
                  : `<div class="rounded-lg bg-duo-orange/10 border border-duo-orange/25 px-3 py-2 text-duo-orange font-cairo font-bold">لم تُجب على السؤال</div>`
              }
              <div class="rounded-lg bg-duo-green/10 border border-duo-green/25 px-3 py-2 text-duo-green font-cairo font-bold">الإجابة الصحيحة: ${esc(q.correctAnswer)}</div>
            </div>
            <p class="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed"><strong class="text-[var(--text-primary)]">التفسير:</strong> ${esc(q.explanation)}</p>
            ${
              q.quote
                ? `<blockquote class="text-xs italic text-[var(--text-muted)] border-r-2 border-duo-purple pr-3">«${esc(q.quote)}»</blockquote>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-res-fav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.getAttribute('data-res-fav'));
        const q = r.wrongItems[i].question;
        const added = toggleFavoriteQuestion(r.fileId, q);
        btn.className = `px-3 py-1 rounded-lg border text-[11px] font-cairo font-bold transition-colors ${
          added
            ? 'border-duo-yellow/50 bg-duo-yellow/15 text-duo-yellow'
            : 'border-[var(--border-color)] bg-[var(--bg-surface)] hover:border-duo-yellow'
        }`;
        btn.textContent = added ? 'محفوظ في المفضلة ★' : 'أضف للمفضلة ☆';
      });
    });
  }

  /* ==================== SETTINGS (GEMINI API KEY) ==================== */
  async function testGeminiConnection() {
    const key = $('input-api-key').value.trim();
    const model = SUPPORTED_MODELS.includes($('select-gemini-model').value)
      ? $('select-gemini-model').value
      : DEFAULT_MODEL;
    const box = $('settings-test-status');
    box.classList.remove('hidden', 'bg-duo-green/15', 'text-duo-green', 'bg-duo-red/15', 'text-duo-red', 'bg-duo-blue/15', 'text-duo-blue');

    if (!key) {
      box.classList.add('bg-duo-red/15', 'text-duo-red');
      box.textContent = 'من فضلك أدخل مفتاح Gemini API أولاً.';
      return;
    }

    box.classList.add('bg-duo-blue/15', 'text-duo-blue');
    box.textContent = 'جاري اختبار الاتصال بـ Gemini...';

    const prevKey = state.apiKey;
    const prevModel = state.model;
    state.apiKey = key;
    state.model = model;

    try {
      const res = await callGeminiJson('أعد JSON بالصيغة التالية فقط: {"ok": true, "message": "متصل بنجاح"}', 0);
      if (res) {
        box.classList.remove('bg-duo-blue/15', 'text-duo-blue');
        box.classList.add('bg-duo-green/15', 'text-duo-green');
        box.textContent = `✓ تم الاتصال بنجاح مع نموذج ${model}!`;
      }
    } catch (err) {
      box.classList.remove('bg-duo-blue/15', 'text-duo-blue');
      box.classList.add('bg-duo-red/15', 'text-duo-red');
      box.textContent = err.message || 'فشل الاتصال. تحقق من صحة المفتاح.';
    } finally {
      state.apiKey = prevKey;
      state.model = prevModel;
    }
  }

  /* ==================== EVENT BINDING ==================== */
  function bindEvents() {
    // Header
    $('btn-go-home').addEventListener('click', () => {
      renderDashboard();
      showView('dashboard');
    });

    $('btn-theme-toggle').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    $('btn-open-settings').addEventListener('click', () => openModal('modal-settings'));
    $('btn-ai-status').addEventListener('click', () => openModal('modal-settings'));
    $('btn-demo-banner-settings').addEventListener('click', () => openModal('modal-settings'));
    $('btn-header-favorites').addEventListener('click', () => openModal('modal-favorites'));

    $('btn-open-upload').addEventListener('click', () => openModal('modal-upload'));
    $('btn-dash-upload').addEventListener('click', () => openModal('modal-upload'));
    $('btn-empty-upload').addEventListener('click', () => openModal('modal-upload'));

    $('btn-dash-sample').addEventListener('click', () => {
      if (state.files.some((f) => f.id === 'sample_ai_101')) {
        openFileWorkspace('sample_ai_101');
        showToast('الملف التجريبي موجود بالفعل — تم فتحه لك!', 'info');
      } else {
        state.files.unshift(globalSampleFile());
        saveState();
        renderDashboard();
        showToast('تمت استعادة الملف التجريبي بنجاح!', 'success');
      }
    });

    // Search & sort
    $('input-search-files').addEventListener('input', renderDashboard);
    $('select-sort-files').addEventListener('change', renderDashboard);

    // Drag & Drop (Dashboard quick zone & Upload modal zone)
    const fileInput = $('input-pdf-files');
    fileInput.addEventListener('change', (e) => {
      handlePdfFilesUpload(e.target.files);
      fileInput.value = '';
    });

    const wireDropzone = (el) => {
      if (!el) return;
      el.addEventListener('click', () => fileInput.click());
      ['dragenter', 'dragover'].forEach((ev) => {
        el.addEventListener(ev, (e) => {
          e.preventDefault();
          e.stopPropagation();
          el.classList.add('dropzone-active');
        });
      });
      ['dragleave', 'drop'].forEach((ev) => {
        el.addEventListener(ev, (e) => {
          e.preventDefault();
          e.stopPropagation();
          el.classList.remove('dropzone-active');
        });
      });
      el.addEventListener('drop', (e) => {
        if (e.dataTransfer?.files?.length) {
          handlePdfFilesUpload(e.dataTransfer.files);
        }
      });
    };

    wireDropzone($('dash-dropzone'));
    wireDropzone($('upload-dropzone'));

    // Modal closes
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // Delete confirm
    $('btn-confirm-delete').addEventListener('click', confirmDeleteFile);

    // Settings actions
    $('btn-toggle-key-vis').addEventListener('click', () => {
      const inp = $('input-api-key');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });
    $('btn-test-api').addEventListener('click', testGeminiConnection);
    $('btn-save-api').addEventListener('click', () => {
      state.apiKey = $('input-api-key').value.trim();
      state.model = SUPPORTED_MODELS.includes($('select-gemini-model').value)
        ? $('select-gemini-model').value
        : DEFAULT_MODEL;
      saveState();
      updateAiStatusUI();
      closeModal('modal-settings');
      showToast(
        state.apiKey
          ? 'تم حفظ مفتاح Gemini API وتفعيل الذكاء الاصطناعي!'
          : 'تم التبديل إلى وضع التجربة (Demo Mode).',
        state.apiKey ? 'success' : 'info'
      );
    });
    $('btn-clear-api').addEventListener('click', () => {
      $('input-api-key').value = '';
      state.apiKey = '';
      saveState();
      updateAiStatusUI();
      showToast('تم مسح المفتاح والعودة لوضع التجربة.', 'info');
    });

    // Favorites modal quiz button
    $('btn-quiz-all-favorites').addEventListener('click', () => {
      if (state.favorites.length === 0) return;
      closeModal('modal-favorites');
      const firstFile = state.files.find((f) => f.id === state.favorites[0].fileId) || {
        id: 'fav_mix',
        name: 'مراجعة المفضلة',
      };
      startQuizSession(
        firstFile,
        state.favorites.map((fv, i) => ({ ...fv, id: `afq_${i}_${Date.now()}` })),
        'مراجعة كل المفضلة'
      );
    });

    // Workspace controls
    $('btn-back-dashboard').addEventListener('click', () => {
      renderDashboard();
      showView('dashboard');
    });
    $('btn-regenerate-summary').addEventListener('click', regenerateActiveSummary);
    $('btn-download-pdf').addEventListener('click', downloadSummaryAsPdf);

    document.querySelectorAll('.ws-mode-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchWorkspaceMode(btn.getAttribute('data-ws-mode')));
    });
    document.querySelectorAll('.summary-subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.summaryTab = btn.getAttribute('data-summary-tab');
        const file = getActiveFile();
        if (file) renderSummaryPanel(file);
      });
    });

    // Quiz builder option groups
    const bindOptionGroup = (groupId, key, transform = (v) => v) => {
      const group = $(groupId);
      if (!group) return;
      group.querySelectorAll('.qb-option').forEach((btn) => {
        btn.addEventListener('click', () => {
          group.querySelectorAll('.qb-option').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          ui.quizConfig[key] = transform(btn.getAttribute('data-value'));
          updateQuizBuilderPreview();
        });
      });
    };

    bindOptionGroup('qb-count-group', 'count', Number);
    bindOptionGroup('qb-difficulty-group', 'difficulty');
    bindOptionGroup('qb-type-group', 'type');
    bindOptionGroup('qb-focus-group', 'focus');
    $('qb-chapter-select').addEventListener('change', (e) => {
      ui.quizConfig.chapterId = e.target.value;
      updateQuizBuilderPreview();
    });
    $('btn-start-quiz').addEventListener('click', handleStartQuizClick);

    // Quiz Mode controls
    $('btn-q-skip').addEventListener('click', skipCurrentQuestion);
    $('btn-q-next').addEventListener('click', goToNextQuestion);
    $('btn-q-submit-fill').addEventListener('click', () => {
      const val = $('input-fill-answer')?.value || '';
      submitAnswer(val);
    });
    $('btn-quiz-finish-early').addEventListener('click', finishQuizSession);

    const toggleActiveQuestionFav = () => {
      const qs = ui.quizSession;
      if (!qs) return;
      const q = qs.questions[qs.index];
      if (!q) return;
      toggleFavoriteQuestion(qs.fileId, q);
      updateFavoriteButtonsUI(q);
    };
    $('btn-q-fav-top').addEventListener('click', toggleActiveQuestionFav);
    $('btn-fb-favorite').addEventListener('click', toggleActiveQuestionFav);

    // Results actions
    $('btn-res-retry').addEventListener('click', () => {
      const r = ui.lastResults;
      if (!r) return;
      const file = state.files.find((f) => f.id === r.fileId) || {
        id: r.fileId,
        name: r.fileName,
      };
      const reshuffled = [...r.questions].sort(() => Math.random() - 0.5);
      startQuizSession(file, reshuffled, 'إعادة الاختبار', r.configMeta);
    });

    $('btn-res-review-wrong').addEventListener('click', () => {
      const r = ui.lastResults;
      if (!r || !r.wrongItems.length) return;
      const file = state.files.find((f) => f.id === r.fileId) || {
        id: r.fileId,
        name: r.fileName,
      };
      const missedQuestions = r.wrongItems.map((it) => it.question);
      startQuizSession(file, missedQuestions, 'مراجعة الأخطاء فقط', r.configMeta);
    });

    $('btn-res-back-workspace').addEventListener('click', () => {
      const r = ui.lastResults;
      if (r && state.files.some((f) => f.id === r.fileId)) {
        openFileWorkspace(r.fileId, 'summary');
      } else {
        renderDashboard();
        showView('dashboard');
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach((m) => m.classList.add('hidden'));
        return;
      }

      if (ui.activeView !== 'quiz' || !ui.quizSession) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

      const qs = ui.quizSession;
      const q = qs.questions[qs.index];
      if (!q) return;

      if (!qs.answeredCurrent && (q.type === 'mcq' || q.type === 'tf')) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < (q.options || []).length) {
          submitAnswer(q.options[idx]);
        }
      } else if (qs.answeredCurrent && e.key === 'Enter') {
        e.preventDefault();
        goToNextQuestion();
      }
    });
  }

  /* ==================== INIT ==================== */
  function init() {
    loadState();
    applyTheme();
    updateAiStatusUI();
    bindEvents();
    renderDashboard();
    showView('dashboard');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
