const $ = s => document.querySelector(s), esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let me = null, meta = null, cur = null;
async function api(url, { method = 'GET', body, form } = {}) {
  const o = { method, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } };
  if (body) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(body); }
  if (form) o.body = form;
  const r = await fetch(url, o);
  if (!r.ok) { let m = 'Request failed'; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
  return r;
}
const J = async (u, o) => (await api(u, o)).json();
async function save(url, fallback, opts) {
  const r = await api(url, opts), m = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || ''), a = document.createElement('a');
  a.href = URL.createObjectURL(await r.blob()); a.download = m ? m[1] : fallback; a.click(); URL.revokeObjectURL(a.href);
}
const msg = (el, t, ok) => { el.innerHTML = t ? `<div class="msg ${ok ? 'ok' : 'er'}">${esc(t)}</div>` : ''; };
const uniq = (a, k, l) => [...new Map(a.map(x => [x[k], { id: x[k], name: x[l] }])).values()];
const fill = (sel, arr) => { sel.innerHTML = '<option value="">-- select --</option>' + arr.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join(''); };
const fdt = s => s ? new Date(s).toLocaleString() : '';

const PORTAL = { '/teacher': 'teacher', '/admin': 'admin', '/student': 'student' }[location.pathname.replace(/\/+$/, '')] || null;
async function boot() {
  me = await J('/api/me'); if (me) return start();
  $('#who').innerHTML = ''; $('#nav').innerHTML = '';
  if (!PORTAL) return chooserView(); PORTAL === 'student' ? studentLoginView() : loginView(PORTAL);
}
function chooserView() {
  $('#main').innerHTML = `<div class="card login"><h2>Welcome</h2><p>Please choose your login:</p><div class="row"><button class="b" id="gs">Student Login</button><button class="b l" id="gt">Teacher Login</button></div></div>`;
  $('#gs').onclick = () => location.href = '/student'; $('#gt').onclick = () => location.href = '/teacher';
}
function loginView(portal) {
  $('#main').innerHTML = `<div class="card login"><h2>${portal === 'admin' ? 'Admin' : 'Teacher'} Login</h2><label>Username</label><input id="u" autocomplete="username"><br><br><label>Password</label><input id="p" type="password" autocomplete="current-password"><div id="e"></div><div class="row"><button class="b" id="go">Login</button></div></div>`;
  const go = async () => { try { me = await J('/api/login', { method: 'POST', body: { username: $('#u').value, password: $('#p').value, portal } }); start(); } catch (e) { msg($('#e'), e.message); } };
  $('#go').onclick = go; $('#p').onkeydown = e => e.key === 'Enter' && go();
}
function studentLoginView() {
  $('#main').innerHTML = `<div class="card login"><h2>Student Login</h2><label>Student ID</label><input id="u" autocomplete="username"><br><br><label>PIN</label><input id="p" type="password" inputmode="numeric" autocomplete="current-password"><div id="e"></div><div class="row"><button class="b" id="go">View my results</button></div><small>Your PIN is given by the school. Do not share it.</small></div>`;
  const go = async () => { try { me = await J('/api/student/login', { method: 'POST', body: { student_no: $('#u').value, pin: $('#p').value } }); start(); } catch (e) { msg($('#e'), e.message); } };
  $('#go').onclick = go; $('#p').onkeydown = e => e.key === 'Enter' && go();
}
async function studentApp() {
  $('#nav').innerHTML = ''; $('#who').innerHTML = `${esc(me.name)} (${esc(me.student_no)}) <button class="b l" id="lo">Logout</button>`;
  $('#lo').onclick = async () => { await api('/api/logout', { method: 'POST' }); me = null; boot(); };
  const d = await J('/api/student/results');
  $('#main').innerHTML = d.map(c => `<div class="card"><h2>${esc(c.grade)} ${esc(c.class_name)} - ${esc(c.year)}</h2>${c.exams.map(examCard).join('') || '<p>No examinations yet.</p>'}</div>`).join('') || '<div class="card">No records found. Please contact the school.</div>';
}
function examCard(x) {
  const h = `<h3>${esc(x.exam)} <small>(${esc(x.term)})</small></h3>`;
  if (!x.complete) return h + '<div class="msg wa" style="background:var(--wa,#fff3d6)">Results are not published yet. They appear after all subject marks are approved.</div>';
  const st = (b, l) => `<div class="stat"><b>${esc(b)}</b>${l}</div>`;
  return h + `<div class="stats" style="grid-template-columns:repeat(4,1fr)">${st(x.total == null ? '-' : x.total + '/' + x.max_total, 'Total')}${st(x.average == null ? '-' : x.average + '%', 'Average')}${st(x.overall_grade, 'Overall grade')}${st(x.rank == null ? '-' : x.rank + ' / ' + x.ranked_count, 'Class rank')}</div>`
    + (x.absent_any ? '<div class="msg er">You were absent for a compulsory subject, so total and rank are not shown.</div>' : '')
    + `<table><tr><th>Subject</th><th>Marks</th><th>Out of</th><th>Grade</th><th>Result</th></tr>${x.subjects.map(s => `<tr><td>${esc(s.subject)}${s.compulsory ? '' : ' <small>(optional)</small>'}</td><td>${s.absent ? 'AB' : s.marks}</td><td>${s.max}</td><td>${esc(s.grade)}</td><td>${s.absent ? 'Absent' : s.passed ? 'Pass' : 'Fail'}</td></tr>`).join('')}</table>`;
}
async function start() {
  if (me.role === 'student') return studentApp();
  meta = await J('/api/meta');
  $('#who').innerHTML = `${esc(me.name)} (${esc(me.role)}) <button class="b l" id="lo">Logout</button>`;
  $('#lo').onclick = async () => { await api('/api/logout', { method: 'POST' }); me = null; boot(); };
  const tabs = [['upload', 'Excel Marks Upload', uploadView], ['history', 'Import History', historyView]];
  if (me.role === 'admin') tabs.push(['review', 'Review & Approve', reviewView], ['bulk', 'Bulk Upload', bulkView], ['config', 'Template Settings', configView], ['data', 'Manage Data', dataView], ['audit', 'Audit Log', auditView]);
  $('#nav').innerHTML = tabs.map(t => `<button data-t="${t[0]}">${t[1]}</button>`).join('');
  $('#nav').onclick = e => { const t = tabs.find(x => x[0] === e.target.dataset.t); if (!t) return; $('#main').onclick = null; $('#main').onchange = null; [...$('#nav').children].forEach(b => b.classList.toggle('on', b === e.target)); t[2](); };
  $('#nav').firstChild.click();
}

// ---------- Teacher workflow: select -> download -> upload -> preview -> confirm ----------
function uploadView() {
  $('#main').innerHTML = `<div class="card"><h3>1. Select examination details</h3><div class="grid">
    ${['year:Academic Year', 'grade:Grade', 'class:Class', 'term:Term', 'exam:Examination', 'subject:Subject'].map(x => { const [i, l] = x.split(':'); return `<div><label>${l}</label><select id="s_${i}"></select></div>`; }).join('')}</div>
    <div id="e1"></div><h3>2. Download Excel template</h3><button class="b" id="dl">Download Excel Template</button>
    <h3>3. Enter marks in Excel, then upload the completed file</h3><div class="row"><input type="file" id="file" accept=".xlsx" style="max-width:420px"><button class="b g" id="up">Upload &amp; Preview</button></div><div id="e2"></div></div><div id="prev"></div>`;
  const S = id => $('#s_' + id), A = meta.assignments, ctx = () => ({ exam_id: S('exam').value, class_id: S('class').value, subject_id: S('subject').value });
  const refresh = () => {
    const y = +S('year').value, g = +S('grade').value, c = +S('class').value, t = +S('term').value;
    const keep = (sel, arr) => { const v = sel.value; fill(sel, arr); if (arr.some(x => String(x.id) === v)) sel.value = v; };
    keep(S('grade'), uniq(A.filter(a => a.year_id === y), 'grade_id', 'grade_name'));
    keep(S('class'), uniq(A.filter(a => a.year_id === y && a.grade_id === g), 'class_id', 'class_name'));
    keep(S('subject'), uniq(A.filter(a => a.class_id === c), 'subject_id', 'subject_name'));
    keep(S('exam'), meta.exams.filter(e => e.year_id === y && e.term_id === t));
  };
  fill(S('year'), meta.years); fill(S('term'), meta.terms);
  ['year', 'grade', 'class', 'term'].forEach(i => S(i).onchange = refresh); refresh();
  const need = () => { const c = ctx(); if (!c.exam_id || !c.class_id || !c.subject_id) { msg($('#e1'), 'Please select year, grade, class, term, examination and subject.'); return null; } msg($('#e1'), ''); return c; };
  $('#dl').onclick = async () => { const c = need(); if (c) try { await save('/api/template?' + new URLSearchParams(c), 'marks.xlsx'); } catch (e) { msg($('#e1'), e.message); } };
  $('#up').onclick = async () => {
    const c = need(), f = $('#file').files[0]; if (!c) return; if (!f) return msg($('#e2'), 'Choose the completed .xlsx file.');
    const fd = new FormData(); fd.append('file', f); Object.entries(c).forEach(([k, v]) => fd.append(k, v));
    $('#up').disabled = true; try { showPreview(await J('/api/imports/upload', { method: 'POST', form: fd })); msg($('#e2'), ''); } catch (e) { msg($('#e2'), e.message); $('#prev').innerHTML = ''; } $('#up').disabled = false;
  };
}
function showPreview(d) {
  const s = d.summary, ok = s.invalid === 0 && s.duplicate === 0;
  $('#prev').innerHTML = `<div class="card"><h3>4. Import preview - ${esc(d.cls)} / ${esc(d.subject)} / ${esc(d.exam)}</h3><div class="stats">
    <div class="stat"><b>${s.total}</b>Total students</div><div class="stat ok"><b>${s.valid}</b>Valid marks</div><div class="stat er"><b>${s.invalid}</b>Invalid</div><div class="stat wa"><b>${s.missing}</b>Missing</div><div class="stat er"><b>${s.duplicate}</b>Duplicates</div></div>
    ${d.issues.length ? `<table><tr><th>Row</th><th>Student ID</th><th>Name</th><th>Entered</th><th>Status</th><th>Problem</th></tr>${d.issues.map(r => `<tr><td>${r.row || '-'}</td><td>${esc(r.student_no)}</td><td>${esc(r.name)}</td><td>${esc(r.raw)}</td><td><span class="tag ${r.status}">${r.status}</span></td><td>${esc(r.message)}</td></tr>`).join('')}</table>` : '<div class="msg ok">No problems found.</div>'}
    <div class="row"><button class="b l" id="er">Download Error Report</button><button class="b g" id="cf" ${s.valid ? '' : 'disabled'}>Confirm &amp; Submit ${s.valid} valid marks</button><button class="b r" id="cn">Cancel</button></div>
    <small>${ok ? '' : 'Only valid rows are saved. Fix the issues in Excel and re-upload to include the rest. '}Saved marks go to the Admin for approval.</small><div id="e3"></div></div>`;
  $('#er').onclick = () => save(`/api/imports/${d.id}/errors`, 'errors.xlsx').catch(e => msg($('#e3'), e.message));
  $('#cn').onclick = async () => { await api(`/api/imports/${d.id}`, { method: 'DELETE' }); $('#prev').innerHTML = ''; };
  $('#cf').onclick = async () => { $('#cf').disabled = true; try { const r = await J(`/api/imports/${d.id}/confirm`, { method: 'POST' });
    msg($('#e3'), `Saved ${r.saved} marks (pending approval).` + (r.blocked ? ` ${r.blocked} already-approved marks were NOT changed - Admin authorization is required.` : ''), true); } catch (e) { msg($('#e3'), e.message); $('#cf').disabled = false; } };
}
const tag = s => `<span class="tag ${s}">${s}</span>`;
async function historyView() {
  const d = await J('/api/imports');
  $('#main').innerHTML = `<div class="card"><h3>Import History</h3><table><tr><th>#</th><th>Uploaded</th><th>Exam</th><th>Class</th><th>Subject</th><th>Teacher</th><th>Valid/Total</th><th>Saved</th><th>Status</th></tr>${d.map(i => `<tr><td>${i.id}</td><td>${fdt(i.created_at)}</td><td>${esc(i.exam)}</td><td>${esc(i.class_name)}</td><td>${esc(i.subject)}</td><td>${esc(i.teacher)}</td><td>${i.valid_count}/${i.total_students}</td><td>${i.saved_count}</td><td>${tag(i.status)}</td></tr>`).join('') || '<tr><td colspan=9>No imports yet.</td></tr>'}</table></div>`;
}

// ---------- Admin ----------
async function reviewView() {
  const d = await J('/api/imports');
  $('#main').innerHTML = `<div class="card"><h3>Submitted marks</h3><div id="e"></div><table><tr><th>#</th><th>Exam / Class / Subject</th><th>Teacher</th><th>Submitted</th><th>Saved</th><th>Status</th><th>Actions</th></tr>${d.map(i => `<tr><td>${i.id}</td><td>${esc(i.exam)}<br>${esc(i.class_name)} - ${esc(i.subject)}</td><td>${esc(i.teacher)}</td><td>${fdt(i.submitted_at)}</td><td>${i.saved_count}${i.has_conflicts ? '<br><small>+ blocked (approved) rows</small>' : ''}</td><td>${tag(i.status)}</td>
    <td><button class="b l" data-f="${i.id}">File</button> ${i.status === 'pending' ? `<button class="b g" data-a="approve" data-id="${i.id}">Approve</button> ${i.has_conflicts ? `<button class="b" data-a="approve" data-o="1" data-id="${i.id}">Approve + overwrite</button> ` : ''}<button class="b r" data-a="reject" data-id="${i.id}">Reject</button>` : ''}</td></tr>`).join('')}</table></div>`;
  $('#main').onclick = async e => { const b = e.target.closest('button'); if (!b) return;
    try { if (b.dataset.f) return save(`/api/admin/imports/${b.dataset.f}/file`, 'upload.xlsx');
      if (b.dataset.a) { const note = b.dataset.a === 'reject' ? prompt('Reason for rejection:') : ''; if (note === null) return; await J(`/api/admin/imports/${b.dataset.id}/review`, { method: 'POST', body: { action: b.dataset.a, overwrite: !!b.dataset.o, note } }); reviewView(); }
    } catch (x) { msg($('#e'), x.message); } };
}
function bulkView() {
  $('#main').innerHTML = `<div class="card"><h3>Bulk upload (multiple subjects / classes)</h3><p>Each file is validated separately using its own template data; valid rows are saved as pending.</p><input type="file" id="fs" accept=".xlsx" multiple><div class="row"><button class="b g" id="go">Upload all</button></div><div id="e"></div><div id="r"></div></div>`;
  $('#go').onclick = async () => { const fd = new FormData(); [...$('#fs').files].forEach(f => fd.append('files', f)); try {
    const r = await J('/api/admin/bulk-upload', { method: 'POST', form: fd });
    $('#r').innerHTML = `<table><tr><th>File</th><th>Result</th></tr>${r.map(x => `<tr><td>${esc(x.file)}</td><td>${x.ok ? `${esc(x.cls)} ${esc(x.subject)}: saved ${x.saved}, invalid ${x.summary.invalid}, missing ${x.summary.missing}, duplicate ${x.summary.duplicate}, blocked ${x.blocked}` : `<span class="tag invalid">Rejected</span> ${esc(x.error)}`}</td></tr>`).join('')}</table>`; msg($('#e'), ''); } catch (e) { msg($('#e'), e.message); } };
}
function configView() {
  $('#main').innerHTML = `<div class="card"><h3>Template Settings - maximum / pass marks, compulsory & optional subjects</h3><label>Examination</label><select id="ex"></select><div id="e"></div><div id="t"></div></div>`;
  fill($('#ex'), meta.exams); const load = async () => {
    const ex = $('#ex').value; if (!ex) return $('#t').innerHTML = '';
    const d = await J('/api/admin/exam-subjects?exam_id=' + ex);
    $('#t').innerHTML = `<table><tr><th>Grade</th><th>Subject</th><th>Max</th><th>Pass</th><th>Compulsory</th><th></th></tr>${d.map(r => `<tr data-g="${r.grade_id}" data-s="${r.subject_id}"><td>${esc(r.grade)}</td><td>${esc(r.subject)}</td><td><input type="number" class="m" value="${r.max_marks}"></td><td><input type="number" class="p" value="${r.pass_marks}"></td><td><input type="checkbox" class="c" ${r.is_compulsory ? 'checked' : ''} style="width:auto"></td><td><button class="b" data-save>Save</button> <button class="b r" data-del>Remove</button></td></tr>`).join('')}
      <tr data-new><td><select class="ng">${meta.grades.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></td><td><select class="ns">${meta.subjects.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></td><td><input type="number" class="m" value="100"></td><td><input type="number" class="p" value="35"></td><td><input type="checkbox" class="c" checked style="width:auto"></td><td><button class="b g" data-save>Add</button></td></tr></table>
      <p><button class="b l" id="sm">Download sample template (first class &amp; subject)</button></p>`;
  };
  $('#ex').onchange = load;
  $('#main').onclick = async e => { const b = e.target.closest('button'); if (!b) return; const tr = b.closest('tr'), ex = $('#ex').value;
    try { if (b.id === 'sm') { const a = meta.assignments[0]; return save('/api/template?' + new URLSearchParams({ exam_id: ex, class_id: a.class_id, subject_id: a.subject_id }), 'sample.xlsx'); }
      const g = tr && (tr.dataset.g || tr.querySelector('.ng')?.value), s = tr && (tr.dataset.s || tr.querySelector('.ns')?.value);
      if (b.hasAttribute('data-save')) await J('/api/admin/exam-subjects', { method: 'PUT', body: { exam_id: ex, grade_id: g, subject_id: s, max_marks: tr.querySelector('.m').value, pass_marks: tr.querySelector('.p').value, is_compulsory: tr.querySelector('.c').checked } });
      if (b.hasAttribute('data-del')) await api(`/api/admin/exam-subjects?exam_id=${ex}&grade_id=${g}&subject_id=${s}`, { method: 'DELETE' });
      msg($('#e'), 'Saved.', true); load(); } catch (x) { msg($('#e'), x.message); } };
}
async function auditView() {
  const d = await J('/api/admin/audit');
  $('#main').innerHTML = `<div class="card"><h3>Audit Log (latest 300)</h3><table><tr><th>Time</th><th>User</th><th>Action</th><th>Details</th><th>IP</th></tr>${d.map(a => `<tr><td>${fdt(a.created_at)}</td><td>${esc(a.username || '-')}</td><td>${esc(a.action)}</td><td>${esc(a.details)}</td><td>${esc(a.ip)}</td></tr>`).join('')}</table></div>`;
}
// ---------- Admin: add / remove school data ----------
const ENT = {
  years: ['Academic Years', [['name', 'Year (e.g. 2027)']]], terms: ['Terms', [['name', 'Term name']]],
  grades: ['Grades', [['name', 'Grade name (e.g. Grade 8)']]], subjects: ['Subjects', [['name', 'Subject name']]],
  classes: ['Classes', [['year_id', 'Academic year', 'years'], ['grade_id', 'Grade', 'grades'], ['name', 'Class (A, B, ...)']]],
  teachers: ['Teachers', [['name', 'Full name'], ['username', 'Username'], ['password', 'Password (min 8 chars)', 'password']]],
  assignments: ['Teacher Assignments', [['teacher_id', 'Teacher', 'teachers'], ['class_id', 'Class', 'classes'], ['subject_id', 'Subject', 'subjects']]],
  students: ['Students', [['class_id', 'Class', 'classes'], ['student_no', 'Student ID'], ['name', 'Full name']]],
  grading: ['Grading Scale (%)', [['name', 'Grade letter (e.g. A)'], ['min_marks', 'Minimum percentage (e.g. 75)']]],
  exams: ['Examinations', [['year_id', 'Academic year', 'years'], ['term_id', 'Term', 'terms'], ['name', 'Examination name'], ['autoconfig', 'Auto-configure all grades/subjects (max 100, pass 35)', 'check']]]
};
let dEnt = 'years', dFilter = '', dMsg = null;
async function dataView() {
  const [title, fields] = ENT[dEnt], opts = {};
  for (const f of fields) if (f[2] && f[2] !== 'password' && f[2] !== 'check') opts[f[2]] = await J('/api/admin/data/' + f[2]);
  const rows = await J('/api/admin/data/' + dEnt + (dEnt === 'students' && dFilter ? '?class_id=' + dFilter : ''));
  const form = fields.map(([k, l, t]) => t === 'check' ? `<div><label><input type="checkbox" data-f="${k}" style="width:auto" checked> ${esc(l)}</label></div>`
    : t === 'password' ? `<div><label>${esc(l)}</label><input type="password" data-f="${k}" autocomplete="new-password"></div>`
    : t ? `<div><label>${esc(l)}</label><select data-f="${k}"><option value="">-- select --</option>${opts[t].map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select></div>`
    : `<div><label>${esc(l)}</label><input data-f="${k}"></div>`).join('');
  const cols = rows.length ? Object.keys(rows[0]).filter(k => k !== 'id') : [];
  const clsOpts = dEnt === 'students' ? opts.classes.map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('') : '';
  const bulk = dEnt === 'students' ? `<div class="card"><h3>Bulk add students from Excel</h3><div class="grid"><div><label>Class</label><select id="bc"><option value="">-- select --</option>${clsOpts}</select></div><div><label>Excel file (.xlsx)</label><input type="file" id="bf" accept=".xlsx"></div></div>
    <div class="row"><button class="b l" data-act="tpl">Download students template</button><button class="b g" data-act="imp">Upload students</button></div><div class="row"><button class="b" data-act="pins">Generate login PINs (Excel)</button><label style="display:inline-flex;gap:4px;margin:0"><input type="checkbox" id="rs" style="width:auto"> reset all PINs of this class</label></div><div id="be"></div>
    <div style="margin-top:12px"><label>Show students of class</label><select id="flt"><option value="">All classes</option>${clsOpts.replace(`value="${esc(dFilter)}"`, `value="${esc(dFilter)}" selected`)}</select></div></div>` : '';
  $('#main').innerHTML = `<div class="card"><h3>Manage Data</h3><div class="row">${Object.entries(ENT).map(([k, v]) => `<button class="b ${k === dEnt ? '' : 'l'}" data-k="${k}">${v[0]}</button>`).join('')}</div></div>
    <div class="card"><h3>Add: ${esc(title)}</h3><div class="grid">${form}</div><div class="row"><button class="b g" data-act="add">Add</button></div><div id="de"></div></div>${bulk}
    <div class="card"><h3>${esc(title)} (${rows.length})</h3><table><tr>${cols.map(c => `<th>${esc(c.replace('_', ' '))}</th>`).join('')}<th></th></tr>${rows.map(r => `<tr>${cols.map(c => `<td>${esc(r[c])}</td>`).join('')}<td>${dEnt === 'students' ? `<button class="b l" data-act="spin" data-no="${esc(r.student_no)}">New PIN</button> ` : ''}${dEnt === 'teachers' ? `<button class="b l" data-act="pw" data-id="${esc(r.id)}">Reset password</button> ` : ''}<button class="b r" data-act="del" data-id="${esc(r.id)}">Remove</button></td></tr>`).join('') || '<tr><td>No records yet.</td></tr>'}</table></div>`;
  if (dMsg) { msg($('#de'), dMsg[0], dMsg[1]); dMsg = null; }
  const main = $('#main'), redo = async (m, ok) => { meta = await J('/api/meta'); dMsg = [m, ok]; dataView(); };
  main.onchange = e => { if (e.target.id === 'flt') { dFilter = e.target.value; dataView(); } };
  main.onclick = async e => {
    const b = e.target.closest('button'); if (!b) return; if (b.dataset.k) { dEnt = b.dataset.k; dFilter = ''; return dataView(); }
    try {
      if (b.dataset.act === 'add') { const body = {}; main.querySelectorAll('[data-f]').forEach(i => body[i.dataset.f] = i.type === 'checkbox' ? i.checked : i.value); await J('/api/admin/data/' + dEnt, { method: 'POST', body }); redo('Added successfully.', true); }
      else if (b.dataset.act === 'del') { if (!confirm('Remove this record?')) return; await api(`/api/admin/data/${dEnt}?id=${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' }); redo('Removed.', true); }
      else if (b.dataset.act === 'pw') { const p = prompt('New password (min 8 characters):'); if (!p) return; await J(`/api/admin/teachers/${b.dataset.id}/password`, { method: 'POST', body: { password: p } }); msg($('#de'), 'Password updated.', true); }
      else if (b.dataset.act === 'pins') { const c = $('#bc').value; if (!c) return msg($('#be'), 'Select a class first.'); await save('/api/admin/student-pins', 'student_pins.xlsx', { method: 'POST', body: { class_id: c, reset: $('#rs').checked } }); msg($('#be'), 'PIN sheet downloaded. Print it and give each student only their own PIN. PINs cannot be viewed again.', true); }
      else if (b.dataset.act === 'spin') { const r = await J('/api/admin/student-pin', { method: 'POST', body: { student_no: b.dataset.no } }); alert(`New PIN for ${b.dataset.no}: ${r.pin}`); }
      else if (b.dataset.act === 'tpl') await save('/api/admin/students-template', 'students_template.xlsx');
      else if (b.dataset.act === 'imp') { const f = $('#bf').files[0], c = $('#bc').value; if (!c || !f) return msg($('#be'), 'Select a class and an .xlsx file.'); const fd = new FormData(); fd.append('class_id', c); fd.append('file', f);
        const r = await J('/api/admin/students-import', { method: 'POST', form: fd }); redo(`Students added: ${r.added}, updated: ${r.updated}.` + (r.errors.length ? ' Skipped: ' + r.errors.join(' | ') : ''), !r.errors.length); }
    } catch (x) { msg($(dEnt === 'students' && ['imp', 'pins'].includes(b.dataset.act) ? '#be' : '#de'), x.message); }
  };
}

boot();
