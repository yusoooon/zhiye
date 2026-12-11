'use strict';
const $ = (id) => document.getElementById(id);
const state = {
  id: localStorage.getItem('ta_session'),
  chapter: Number(sessionStorage.getItem('ta_scope') || 0),
  batch: false,
  chapters: [],
  busy: false,
  pending: null,
  assess: 'course'
};
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function button(text, fn, cls) {
  const el = node('button', text, cls);
  el.type = 'button';
  el.addEventListener('click', fn);
  return el;
}
async function api(path, body) {
  if (window.courseBrowserRequest) return window.courseBrowserRequest(path, body);
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
  );
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw Error('未收到服务响应，请稍后重试。');
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '请求失败，请重试。');
  return data;
}
function remember(id) {
  state.id = id;
  localStorage.setItem('ta_session', id);
}
function notice(text) {
  $('notice').textContent = text;
}
function lock(value) {
  state.busy = value;
  for (const id of ['send', 'fresh', 'overview', 'practice', 'path']) $(id).disabled = value;
  for (const id of ['one-question', 'many-questions', 'all-course', 'chapter-select'])
    $(id).disabled = value;
  $('chapters')
    .querySelectorAll('button')
    .forEach((el) => {
      el.disabled = value;
    });
  $('messages').setAttribute('aria-busy', String(value));
}
function modal(title, ...content) {
  $('dialog-title').textContent = title;
  $('dialog-body').replaceChildren(...content);
  if (!$('dialog').open) $('dialog').showModal();
}
$('close').onclick = () => $('dialog').close();
function turn(who) {
  const block = node('article', null, 'turn ' + who);
  block.append(node('h3', who === 'user' ? '我的提问' : '课程助教'));
  $('messages').append(block);
  return block;
}
function locationOf(s) {
  return '第' + s.chapter + '章 · 第' + s.page + '页';
}
async function evidence(s) {
  const title = locationOf(s);
  const excerpt = node('p', s.snippet || '', 'pre');
  const full = node('div', '正在读取课件页…', 'page-text');
  modal(title, node('p', s.doc || s.chapter_title || '', 'meta'), excerpt, full);
  try {
    const id =
      s.id || 'ch' + String(s.chapter).padStart(2, '0') + '-p' + String(s.page).padStart(3, '0');
    const page = await api('/api/pages/' + encodeURIComponent(id));
    full.textContent = page.text || '这一页没有可提取的文字。';
  } catch (err) {
    full.textContent = err.message;
  }
}
function withCitations(block, answer, sources) {
  const p = node('p');
  for (const part of (answer || '').split(/(\[\d+\])/)) {
    const match = /^\[(\d+)\]$/.exec(part);
    const source = match && sources.find((s) => s.idx === Number(match[1]));
    p.append(source ? button(part, () => evidence(source), 'cite') : document.createTextNode(part));
  }
  block.append(p);
  if (sources.length) {
    const listing = node('details');
    listing.append(node('summary', '课件依据（' + sources.length + '）'));
    const row = node('div', null, 'row');
    sources.forEach((s) => row.append(button(locationOf(s), () => evidence(s), 'evidence')));
    listing.append(row);
    block.append(listing);
  }
}
function renderPath(block, path) {
  if (!path) return;
  for (const step of path.steps) {
    const box = node('div', null, 'step');
    box.append(
      node('strong', step.order + ' · 第' + step.chapter + '章 ' + step.title),
      node('p', step.kind + ' · 约 ' + step.minutes + ' 分钟', 'meta'),
      node('p', step.reason)
    );
    if (step.source) box.append(button('阅读' + step.pages, () => evidence(step.source)));
    block.append(box);
  }
}
function assistant(r) {
  const block = turn('assistant');
  withCitations(block, r.answer, r.sources || []);
  renderPath(block, r.learning_path);
  if (r.insufficient) block.append(node('div', '资料不足', 'warning'));
  if (r.trace?.length) {
    const detail = node('details');
    detail.append(node('summary', '查看处理过程'));
    r.trace.forEach((t) => detail.append(node('p', t.step + ' · ' + t.detail, 'meta')));
    block.append(detail);
  }
  if (r.quiz) quizCard(block, r.quiz);
  if (r.followups?.length) {
    const row = node('div', null, 'row');
    r.followups.forEach((q) => row.append(button(q, () => send(q))));
    block.append(row);
  }
  return block;
}
function gradeView(block, result) {
  block.append(node('p', '本次得分 ' + result.score + ' 分', 'score'));
  for (const [i, item] of (result.items || []).entries()) {
    const fb = node('div', null, 'feedback');
    const label = item.credit === 0.5 ? '部分掌握' : item.correct ? '掌握' : '待复习';
    fb.append(
      node('b', '第' + (i + 1) + '题 · ' + label + ' · ' + (item.method || '自动判分')),
      node('p', '我的作答：' + (item.your_text || '未作答')),
      node('p', '参考答案：' + item.answer_text)
    );
    if (item.explanation) fb.append(node('p', item.explanation));
    (item.sources || [item.source])
      .filter(Boolean)
      .forEach((s) => fb.append(button(locationOf(s), () => evidence(s))));
    block.append(fb);
  }
  if (result.advice) block.append(node('p', result.advice));
}
function quizCard(block, quiz) {
  if (state.pending) {
    sessionStorage.removeItem(state.pending.draftKey);
    state.pending.box.replaceChildren(node('p', '该题卡已被新测验替换。', 'meta'));
  }
  const box = node('section');
  block.append(box);
  const draftKey = 'ta_draft_' + quiz.quiz_id;
  let draft = [];
  try {
    draft = JSON.parse(sessionStorage.getItem(draftKey) || '[]');
  } catch {
    draft = [];
  }
  const record = { box, quiz, draftKey };
  state.pending = record;
  const form = node('form');
  box.append(form);
  const readers = [];
  quiz.questions.forEach((q, i) => {
    const field = node('fieldset', null, 'question');
    field.append(node('legend', i + 1 + '. ' + (q.qtype || '单选')), node('p', q.stem));
    if (['single_choice', 'multiple_choice', 'true_false'].includes(q.type)) {
      const multi = q.type === 'multiple_choice';
      const inputs = q.options.map((text, j) => {
        const label = node('label', null, 'choice'),
          control = node('input');
        control.type = multi ? 'checkbox' : 'radio';
        control.name = quiz.quiz_id + '-' + i;
        control.value = String(j);
        control.checked = multi ? Array.isArray(draft[i]) && draft[i].includes(j) : draft[i] === j;
        label.append(control, node('span', text));
        field.append(label);
        return control;
      });
      readers.push(() => {
        const chosen = inputs.filter((x) => x.checked).map((x) => Number(x.value));
        return multi ? chosen : (chosen[0] ?? null);
      });
    } else {
      const input = node('textarea');
      input.maxLength = 4000;
      input.rows = 2;
      input.value = typeof draft[i] === 'string' ? draft[i] : '';
      input.setAttribute('aria-label', '第' + (i + 1) + '题作答');
      field.append(input);
      readers.push(() => input.value.trim());
    }
    form.append(field);
  });
  form.addEventListener('input', () =>
    sessionStorage.setItem(draftKey, JSON.stringify(readers.map((read) => read())))
  );
  const error = node('p', null, 'warning');
  error.setAttribute('role', 'status');
  const submit = node('button', '提交答案', 'primary');
  submit.type = 'submit';
  form.append(submit, error);
  async function post(answers, reviews) {
    if (state.busy || state.pending !== record) return;
    lock(true);
    submit.disabled = true;
    error.textContent = '';
    try {
      const res = await api('/api/quiz/grade', {
        session_id: state.id,
        quiz_id: quiz.quiz_id,
        answers,
        reviews
      });
      if (res.needs_review) {
        reviewForm(res, answers);
      } else {
        sessionStorage.removeItem(draftKey);
        state.pending = null;
        box.replaceChildren();
        gradeView(box, res);
        notice('已更新学情。');
      }
    } catch (err) {
      error.textContent = err.message;
    } finally {
      lock(false);
      submit.disabled = false;
    }
  }
  function reviewForm(res, answers) {
    const review = node('form'),
      controls = [];
    review.append(
      node('h3', '对照课件自评'),
      node('p', '请对照参考答案和原文，确认开放题掌握程度。完整计 1 分，部分计 0.5 分。')
    );
    for (const item of res.review_items) {
      const row = node('div', null, 'review');
      row.append(
        node('strong', item.stem),
        node('p', '我的作答：' + item.your_text),
        node('p', '参考答案：' + item.answer_text)
      );
      (item.sources || [item.source]).forEach((s) =>
        row.append(button(locationOf(s), () => evidence(s)))
      );
      const label = node('label', '掌握程度', 'field'),
        select = node('select');
      [
        ['', '请选择'],
        ['1', '完整掌握'],
        ['0.5', '部分掌握'],
        ['0', '需要复习']
      ].forEach(([v, t]) => select.add(new Option(t, v)));
      select.required = true;
      select.setAttribute('aria-label', '掌握程度');
      label.append(select);
      row.append(label);
      review.append(row);
      controls.push([item.index, select]);
    }
    submit.textContent = '确认自评并记录';
    review.append(submit, error);
    box.replaceChildren(review);
    review.onsubmit = (e) => {
      e.preventDefault();
      post(answers, Object.fromEntries(controls.map(([i, s]) => [String(i), Number(s.value)])));
    };
  }
  form.onsubmit = (e) => {
    e.preventDefault();
    const answers = readers.map((read) => read());
    if (answers.some((a) => a === null || a === '' || (Array.isArray(a) && !a.length))) {
      error.textContent = '每道题完成后即可提交。';
      return;
    }
    post(answers);
  };
  if (quiz.submitted_answers) {
    form.querySelectorAll('input,textarea').forEach((input) => (input.disabled = true));
    submit.textContent = '继续自评';
    form.onsubmit = (e) => {
      e.preventDefault();
      post(quiz.submitted_answers);
    };
  }
}
function isQuizRequest(q) {
  return /出.{0,16}题|再来.{0,6}题|生成.{0,20}题|测验|组卷/.test(q) && !/依据|出处/.test(q);
}
async function send(raw) {
  const q = raw.trim();
  if (state.busy) return;
  if (!q) {
    notice('请输入课程问题。');
    $('input').focus();
    return;
  }
  if (state.pending && isQuizRequest(q) && !confirm('生成新测验会替换当前未交题卡。继续吗？'))
    return;
  lock(true);
  notice('正在查阅课件…');
  const request = turn('user');
  request.append(node('p', q));
  try {
    const r = await api('/api/chat', {
      session_id: state.id,
      message: q,
      scope: state.chapter ? 'chapter' : 'course',
      chapter: state.chapter || undefined
    });
    remember(r.session_id);
    if ($('input').value.trim() === q) $('input').value = '';
    const response = assistant(r);
    notice('');
    response.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (err) {
    request.append(node('p', '发送失败，可重新提交。', 'warning'));
    notice(err.message);
  } finally {
    lock(false);
  }
}
function setQuestionMode(batch) {
  state.batch = batch;
  $('input').hidden = batch;
  $('batch-input').hidden = !batch;
  const label = $('question-label');
  label.htmlFor = batch ? 'batch-input' : 'input';
  label.textContent = batch
    ? '每行一个独立问题，最多 8 个'
    : state.chapter
      ? '向课程助教提问'
      : '向全课程提问';
  $('one-question').setAttribute('aria-pressed', String(!batch));
  $('many-questions').setAttribute('aria-pressed', String(batch));
  $('keyboard-hint').textContent = batch
    ? 'Enter 换行 · Ctrl / ⌘ + Enter 一起发送'
    : 'Enter 发送 · Shift + Enter 换行';
  $('send').textContent = batch ? '一起发送' : '发送';
}
async function sendBatch() {
  if (state.busy) return;
  const input = $('batch-input');
  const draft = input.value;
  const questions = draft
    .split(/\r?\n/)
    .map((q) => q.trim())
    .filter(Boolean);
  if (!questions.length || questions.length > 8) {
    notice('请每行输入一个问题，每批可提交 1 至 8 个。');
    input.focus();
    return;
  }
  lock(true);
  notice('正在分别查阅 ' + questions.length + ' 个问题的课件依据…');
  try {
    const result = await api('/api/questions', { session_id: state.id, questions });
    remember(result.session_id);
    const first = $('messages').childElementCount;
    for (const item of result.results) {
      turn('user').append(node('p', item.question));
      assistant(item);
    }
    if (input.value === draft) input.value = '';
    notice('已返回 ' + result.results.length + ' 个问题的结果。');
    $('messages').children[first]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } catch (err) {
    notice(err.message);
  } finally {
    lock(false);
  }
}
function selectChapter(n) {
  const chapter = state.chapters.find((c) => c.chapter === n);
  if (n && !chapter) return;
  state.chapter = n;
  sessionStorage.setItem('ta_scope', String(n));
  $('chapter-select').value = String(n);
  $('all-course').setAttribute('aria-current', String(!n));
  $('workspace-title').textContent = n ? '课程学习手记' : '全课程提问';
  $('chapter-actions').hidden = !n;
  $('question-modes').hidden = Boolean(n);
  setQuestionMode(false);
  notice('');
  const sample = $('sample');
  sample.replaceChildren();
  if (chapter?.example) {
    sample.append(node('h2', '本章示例'), node('p', chapter.example.question));
    const actions = node('div', null, 'row');
    actions.append(
      button('用课件回答', () => send('第' + n + '章：' + chapter.example.question)),
      button('复制给个人 AI', async () => {
        try {
          await navigator.clipboard.writeText(chapter.example.prompt);
          notice('已复制问题、课件摘录和引用要求。');
        } catch {
          const input = node('textarea');
          input.value = chapter.example.prompt;
          input.rows = 8;
          input.setAttribute('aria-label', '可复制的提示词');
          modal('复制给个人 AI', input);
          input.select();
        }
      })
    );
    sample.append(actions);
  }
  $('chapter-title').textContent = chapter
    ? '第' + n + '章 · ' + chapter.title + '　/　' + chapter.pages + ' 页'
    : '在全部 ' + state.chapters.length + ' 章课件中查找答案，点击引用可核对原页。';
  $('chapters')
    .querySelectorAll('button')
    .forEach((el) => el.setAttribute('aria-current', String(Number(el.value) === n)));
}
function setupPractice() {
  const type = node('select'),
    count = node('select');
  type.setAttribute('aria-label', '题型');
  count.setAttribute('aria-label', '题量');
  const types =
    state.assess === 'local'
      ? ['单选', '判断']
      : ['单选', '多选', '判断', '填空', '简答', '名词解释', '混合'];
  types.forEach((t) => type.add(new Option(t, t)));
  for (let i = 1; i <= 10; i++) count.add(new Option(i + ' 道', String(i)));
  const l1 = node('label', '题型', 'field'),
    l2 = node('label', '题量', 'field');
  l1.append(type);
  l2.append(count);
  modal(
    '第' + state.chapter + '章 · 章节测验',
    l1,
    l2,
    button(
      '生成测验',
      () => {
        $('dialog').close();
        send('第' + state.chapter + '章出' + count.value + '道' + type.value + '题');
      },
      'primary'
    )
  );
}
async function showProfile() {
  if (!state.id) {
    modal('我的学情', node('p', '完成章节测验后，这里会记录薄弱点、成绩和复习建议。'));
    return;
  }
  const body = node('section', '正在读取…');
  modal('我的学情', body);
  try {
    const s = await api('/api/session/' + encodeURIComponent(state.id));
    body.replaceChildren();
    body.append(node('h3', '测验记录'));
    if (!s.quiz_history.length) body.append(node('p', '当前会话还没有已交测验。'));
    for (const h of [...s.quiz_history].reverse()) {
      const details = node('details');
      details.append(node('summary', '第' + h.chapter + '章 · ' + h.score + ' 分'));
      gradeView(details, h);
      body.append(details);
    }
    body.append(
      node('h3', '薄弱知识点'),
      node(
        'p',
        s.weak_points.map((k) => '第' + k.chapter + '章 · ' + k.term).join('；') ||
          '当前没有已记录的薄弱点。'
      )
    );
    const quality = s.quality;
    body.append(
      node('h3', '引用检查'),
      node(
        'p',
        '问答 ' +
          quality.answers +
          ' 次，有效引用 ' +
          quality.answers_with_valid_citation +
          ' 次，资料不足 ' +
          quality.insufficient_evidence_count +
          ' 次。'
      )
    );
    body.append(
      button('生成复习路径', () => {
        $('dialog').close();
        send('根据我的薄弱点推荐学习路径');
      })
    );
  } catch (err) {
    body.textContent = err.message;
  }
}
async function boot() {
  lock(true);
  try {
    const [h, catalog] = await Promise.all([api('/api/health'), api('/api/chapters')]);
    state.assess = h.assessment;
    state.chapters = catalog.chapters;
    $('scale').textContent = h.chapters + ' 章 · ' + h.pages.toLocaleString('zh-CN') + ' 页课件';
    $('mode').textContent = h.llm ? '已连接大模型 · ' + h.llm_model : '离线课件问答';
    catalog.chapters.forEach((c) => {
      const b = button('', () => selectChapter(c.chapter));
      b.value = c.chapter;
      b.append(node('span', String(c.chapter).padStart(2, '0')), document.createTextNode(c.title));
      $('chapters').append(b);
      $('chapter-select').add(new Option('第' + c.chapter + '章 · ' + c.title, String(c.chapter)));
    });
    selectChapter(catalog.chapters.some((c) => c.chapter === state.chapter) ? state.chapter : 0);
    if (state.id) {
      const s = await api('/api/session/' + encodeURIComponent(state.id));
      remember(s.id);
      let restored = false;
      for (const t of s.turns) {
        if (t.role === 'user') turn('user').append(node('p', t.content));
        else {
          const active = s.pending_quiz && t.meta?.quiz_id === s.pending_quiz.quiz_id;
          assistant({
            answer: t.content,
            sources: t.sources,
            insufficient: t.meta?.insufficient,
            learning_path: t.meta?.learning_path,
            quiz: active ? s.pending_quiz : null
          });
          if (active) restored = true;
        }
      }
      if (s.pending_quiz && !restored) quizCard(turn('assistant'), s.pending_quiz);
    }
  } catch (err) {
    notice('服务连接失败：' + err.message);
  } finally {
    lock(false);
  }
  if (new URLSearchParams(location.search).get('demo') === '1' && !$('messages').children.length) {
    await send('自主计算的目标是什么？');
    await send('它有哪些特性？');
    await send('第4章出两道单选题');
  }
}
$('all-course').onclick = () => selectChapter(0);
$('one-question').onclick = () => {
  setQuestionMode(false);
  $('input').focus();
};
$('many-questions').onclick = () => {
  setQuestionMode(true);
  $('batch-input').focus();
};
$('batch-input').onkeydown = (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    sendBatch();
  }
};
$('chapter-select').onchange = (e) => selectChapter(Number(e.target.value));
$('overview').onclick = () => send('第' + state.chapter + '章讲了什么？');
$('path').onclick = () => send('推荐第' + state.chapter + '章的学习路径');
$('practice').onclick = setupPractice;
$('profile').onclick = showProfile;
$('fresh').onclick = async () => {
  if (state.id && !confirm('开始新的学习会话？当前会话将结束。')) return;
  lock(true);
  try {
    const r = await api('/api/reset', {});
    remember(r.session_id);
    if (state.pending) sessionStorage.removeItem(state.pending.draftKey);
    state.pending = null;
    $('messages').replaceChildren();
    $('input').value = '';
    $('batch-input').value = '';
    notice('已开始新会话。');
  } catch (err) {
    notice(err.message);
  } finally {
    lock(false);
  }
};
$('composer').onsubmit = (e) => {
  e.preventDefault();
  if (state.batch) sendBatch();
  else send($('input').value);
};
$('input').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send(e.target.value);
  }
};
boot();
