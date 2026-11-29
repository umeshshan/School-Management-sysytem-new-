require('dotenv').config();
const express = require('express'), session = require('express-session'), helmet = require('helmet'), rateLimit = require('express-rate-limit');
const ExcelJS = require('exceljs'), bcrypt = require('bcryptjs'), multer = require('multer'), mysql = require('mysql2/promise');
const crypto = require('crypto'), path = require('path'), fs = require('fs');
const { buildTemplate, readWorkbook, buildErrorReport, sign } = require('./lib/excel');

const SCHOOL = 'Ke/De Nakkavita Kanishta Vidyalaya';
const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const pool = mysql.createPool({ host: process.env.DB_HOST || 'localhost', user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'nakkavita_school', connectionLimit: 10, decimalNumbers: true });
const q = async (sql, p = []) => (await pool.query(sql, p))[0];
const bad = (m, s = 400) => Object.assign(new Error(m), { status: s });
const ah = fn => (req, res, next) => fn(req, res, next).catch(next);
const audit = (uid, action, details, req, conn) => (conn || pool).query('INSERT INTO audit_logs(user_id,action,details,ip) VALUES (?,?,?,?)', [uid, action, String(details).slice(0, 2000), req ? req.ip : null]).catch(() => {});

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'] } } }));
app.use(express.json({ limit: '100kb' }));
app.use(session({ name: 'sid', secret: process.env.SESSION_SECRET || 'dev-only-secret', resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 8 * 3600e3 } })); // use a persistent session store in production
app.use((req, res, next) => (req.method !== 'GET' && req.get('x-requested-with') !== 'fetch') ? res.status(403).json({ error: 'Forbidden' }) : next()); // CSRF guard
app.use(express.static(path.join(__dirname, 'public')));
app.get(['/teacher', '/admin', '/student'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 30 },
  fileFilter: (req, f, cb) => /\.xlsx$/i.test(f.originalname) ? cb(null, true) : cb(bad('Only .xlsx files are accepted.')) });
const needLogin = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Please log in.' });
const needAdmin = (req, res, next) => req.session.user && req.session.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only.' });

// ---------- Auth ----------
app.post('/api/login', rateLimit({ windowMs: 15 * 60e3, max: 20 }), ah(async (req, res) => {
  const { username, password } = req.body || {};
  const [u] = await q('SELECT * FROM users WHERE username=? AND active=1', [String(username || '')]);
  if (!u || !(await bcrypt.compare(String(password || ''), u.password_hash))) { await audit(null, 'LOGIN_FAILED', username, req); throw bad('Invalid username or password.', 401); }
  if (req.body.portal && req.body.portal !== u.role) { await audit(u.id, 'WRONG_PORTAL', req.body.portal, req); throw bad(`This login page is for ${req.body.portal}s only. Please use the correct link.`, 403); }
  await new Promise((ok, no) => req.session.regenerate(e => e ? no(e) : ok()));
  req.session.user = { id: u.id, name: u.full_name, role: u.role };
  await audit(u.id, 'LOGIN', '', req);
  res.json({ ...req.session.user, school: SCHOOL });
}));
app.post('/api/logout', (req, res) => { const id = req.session.user && req.session.user.id; audit(id, 'LOGOUT', '', req); req.session.destroy(() => res.json({ ok: true })); });
app.get('/api/me', (req, res) => res.json(req.session.user ? { ...req.session.user, school: SCHOOL } : req.session.student ? { role: 'student', name: req.session.student.name, student_no: req.session.student.no, school: SCHOOL } : null));

// ---------- Metadata for dropdowns (teachers only see their own classes/subjects) ----------
app.get('/api/meta', needLogin, ah(async (req, res) => {
  const u = req.session.user;
  const base = 'SELECT c.id class_id,c.name class_name,c.year_id,c.grade_id,g.name grade_name,s.id subject_id,s.name subject_name';
  const assignments = u.role === 'admin' ? await q(`${base} FROM classes c JOIN grades g ON g.id=c.grade_id CROSS JOIN subjects s ORDER BY g.name,c.name,s.name`)
    : await q(`${base} FROM teacher_assignments ta JOIN classes c ON c.id=ta.class_id JOIN grades g ON g.id=c.grade_id JOIN subjects s ON s.id=ta.subject_id WHERE ta.teacher_id=? ORDER BY g.name,c.name,s.name`, [u.id]);
  const out = { assignments, years: await q('SELECT * FROM academic_years ORDER BY name DESC'), terms: await q('SELECT * FROM terms ORDER BY id'), exams: await q('SELECT * FROM exams ORDER BY id DESC') };
  if (u.role === 'admin') { out.grades = await q('SELECT * FROM grades ORDER BY name'); out.subjects = await q('SELECT * FROM subjects ORDER BY name'); }
  res.json(out);
}));

// ---------- Helpers ----------
const canTeach = async (u, classId, subjectId) => u.role === 'admin' || (await q('SELECT 1 FROM teacher_assignments WHERE teacher_id=? AND class_id=? AND subject_id=?', [u.id, classId, subjectId])).length > 0;

async function loadContext(examId, classId, subjectId) {
  const [exam] = await q('SELECT e.id,e.name,e.year_id,y.name year,t.name term FROM exams e JOIN academic_years y ON y.id=e.year_id JOIN terms t ON t.id=e.term_id WHERE e.id=?', [examId]);
  const [cls] = await q('SELECT c.id,c.name,c.year_id,c.grade_id,g.name grade FROM classes c JOIN grades g ON g.id=c.grade_id WHERE c.id=?', [classId]);
  const [subject] = await q('SELECT id,name FROM subjects WHERE id=?', [subjectId]);
  if (!exam || !cls || !subject) throw bad('Invalid examination, class or subject.');
  if (exam.year_id !== cls.year_id) throw bad('The class does not belong to the examination academic year.');
  const [cfg] = await q('SELECT max_marks,pass_marks,is_compulsory FROM exam_subjects WHERE exam_id=? AND grade_id=? AND subject_id=?', [examId, cls.grade_id, subjectId]);
  if (!cfg) throw bad('This subject is not configured for this exam/grade. Ask the Admin to configure it.');
  const students = await q('SELECT id,student_no,full_name FROM students WHERE class_id=? AND active=1 ORDER BY student_no', [classId]);
  return { exam, cls, subject, cfg, students };
}

// ---------- Step 3: Download Excel template ----------
app.get('/api/template', needLogin, ah(async (req, res) => {
  const examId = +req.query.exam_id, classId = +req.query.class_id, subjectId = +req.query.subject_id;
  if (!(await canTeach(req.session.user, classId, subjectId))) { await audit(req.session.user.id, 'TEMPLATE_DENIED', `class ${classId} subject ${subjectId}`, req); throw bad('You are not assigned to this class/subject.', 403); }
  const ctx = await loadContext(examId, classId, subjectId);
  if (!ctx.students.length) throw bad('No active students in this class.');
  const buf = await buildTemplate({ school: SCHOOL, ...ctx });
  await audit(req.session.user.id, 'TEMPLATE_DOWNLOAD', `exam ${examId} class ${classId} subject ${subjectId}`, req);
  const name = `Marks_${ctx.cls.grade}_${ctx.cls.name}_${ctx.subject.name}_${ctx.exam.term}.xlsx`.replace(/[^\w.-]+/g, '_');
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"` }).send(Buffer.from(buf));
}));

// ---------- Step 5/6: Analyse uploaded workbook (never trusts the file; everything is re-checked against MySQL) ----------
async function analyze(buffer, user, expected) {
  const wbData = await readWorkbook(buffer).catch(e => { throw bad(e.message); });
  const { examId, classId, subjectId, sig } = wbData.meta;
  if (sig !== sign(examId, classId, subjectId)) throw bad('Template signature is invalid. Download a fresh template from the system.');
  if (expected && (expected.examId !== examId || expected.classId !== classId || expected.subjectId !== subjectId)) throw bad('The file does not match the examination / class / subject you selected.');
  if (!(await canTeach(user, classId, subjectId))) throw bad('Unauthorized: you are not assigned to this class/subject.', 403);
  const ctx = await loadContext(examId, classId, subjectId);
  const max = Number(ctx.cfg.max_marks), byNo = new Map(ctx.students.map(s => [s.student_no, s])), seen = new Set(), rows = [];
  for (const { row, v } of wbData.rows) {
    const no = String(v[0] ?? '').trim(), raw = v[6] == null ? '' : String(v[6]).trim(), st = byNo.get(no);
    const r = { row, student_no: no, name: v[1] || '', raw, status: 'valid', message: '', student_id: st ? st.id : null };
    const fail = (status, message) => { r.status = status; r.message = message; rows.push(r); };
    if (!no) { fail('invalid', 'Missing Student ID.'); continue; }
    if (!st) { fail('invalid', 'Invalid Student ID (not in this class).'); continue; }
    r.name = st.full_name;
    if (seen.has(no)) { fail('duplicate', 'Duplicate record - first occurrence is used.'); continue; }
    seen.add(no);
    if (String(v[4] ?? '').trim() !== ctx.subject.name) { fail('invalid', `Unauthorized subject "${v[4]}" in row.`); continue; }
    if (String(v[3] ?? '').trim() !== ctx.cls.name || String(v[2] ?? '').trim() !== ctx.cls.grade) { fail('invalid', 'Grade/Class does not match the template.'); continue; }
    if (Number(v[5]) !== max) { fail('invalid', `Maximum marks altered (expected ${max}).`); continue; }
    if (raw === '') { fail('missing', 'Marks not entered.'); continue; }
    if (raw.toUpperCase() === 'AB') { r.absent = true; r.marks = null; rows.push(r); continue; }
    const n = Number(raw);
    if (!Number.isFinite(n) || !/^\d+(\.\d{1,2})?$/.test(raw)) { fail('invalid', 'Marks must be a number (max 2 decimals) or AB.'); continue; }
    if (n < 0 || n > max) { fail('invalid', `Marks ${n} exceed the allowed range 0-${max}.`); continue; }
    r.marks = n; rows.push(r);
  }
  for (const s of ctx.students) if (!seen.has(s.student_no)) rows.push({ row: 0, student_no: s.student_no, name: s.full_name, raw: '', status: 'missing', message: 'Student row missing from the file.' });
  const count = st => rows.filter(r => r.status === st).length;
  return { ctx, rows, summary: { total: ctx.students.length, valid: count('valid'), invalid: count('invalid'), missing: count('missing'), duplicate: count('duplicate') } };
}

async function storePreview(a, user, file) {
  const stored = crypto.randomBytes(16).toString('hex') + '.xlsx';
  fs.writeFileSync(path.join(UPLOAD_DIR, stored), file.buffer, { mode: 0o600 });
  const s = a.summary;
  const [r] = await pool.query('INSERT INTO imports(exam_id,class_id,subject_id,teacher_id,original_name,stored_name,status,total_students,valid_count,invalid_count,missing_count,duplicate_count,preview_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [a.ctx.exam.id, a.ctx.cls.id, a.ctx.subject.id, user.id, file.originalname.slice(0, 250), stored, 'preview', s.total, s.valid, s.invalid, s.missing, s.duplicate, JSON.stringify(a.rows)]);
  return r.insertId;
}

// ---------- Step 7: Confirm & save in ONE transaction ----------
async function commitImport(id, user, req) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[imp]] = await conn.query('SELECT * FROM imports WHERE id=? FOR UPDATE', [id]);
    if (!imp || (user.role !== 'admin' && imp.teacher_id !== user.id)) throw bad('Import not found.', 404);
    if (imp.status !== 'preview') throw bad('This import was already submitted or cancelled.');
    if (!(await canTeach(user, imp.class_id, imp.subject_id))) throw bad('Unauthorized.', 403);
    const rows = JSON.parse(imp.preview_json).filter(r => r.status === 'valid'), conflicts = [];
    let saved = 0;
    for (const r of rows) {
      const [[ex]] = await conn.query('SELECT status FROM marks WHERE exam_id=? AND student_id=? AND subject_id=? FOR UPDATE', [imp.exam_id, r.student_id, imp.subject_id]);
      if (ex && ex.status === 'approved') { conflicts.push({ ...r, message: 'Already approved - Admin authorization required to overwrite.' }); continue; }
      await conn.query(`INSERT INTO marks(exam_id,student_id,subject_id,marks,absent,status,import_id,uploaded_by,uploaded_at) VALUES (?,?,?,?,?,'pending',?,?,NOW())
        ON DUPLICATE KEY UPDATE marks=VALUES(marks),absent=VALUES(absent),status='pending',import_id=VALUES(import_id),uploaded_by=VALUES(uploaded_by),uploaded_at=NOW(),approved_by=NULL,approved_at=NULL`,
        [imp.exam_id, r.student_id, imp.subject_id, r.marks ?? null, r.absent ? 1 : 0, id, user.id]);
      saved++;
    }
    await conn.query("UPDATE imports SET status='pending',saved_count=?,conflict_json=?,submitted_at=NOW() WHERE id=?", [saved, conflicts.length ? JSON.stringify(conflicts) : null, id]);
    await audit(user.id, 'IMPORT_SUBMITTED', `import ${id}: saved ${saved}, blocked ${conflicts.length}`, req, conn);
    await conn.commit();
    return { saved, blocked: conflicts.length };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

app.post('/api/imports/upload', needLogin, upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw bad('Please choose an .xlsx file.');
  const b = req.body, expected = { examId: +b.exam_id, classId: +b.class_id, subjectId: +b.subject_id };
  let a;
  try { a = await analyze(req.file.buffer, req.session.user, expected); }
  catch (e) { await audit(req.session.user.id, 'UPLOAD_REJECTED', e.message, req); throw e; }
  const id = await storePreview(a, req.session.user, req.file);
  await audit(req.session.user.id, 'UPLOAD_PREVIEW', `import ${id} ${JSON.stringify(a.summary)}`, req);
  res.json({ id, summary: a.summary, exam: a.ctx.exam.name, cls: `${a.ctx.cls.grade} ${a.ctx.cls.name}`, subject: a.ctx.subject.name,
    issues: a.rows.filter(r => r.status !== 'valid').slice(0, 300), preview: a.rows.filter(r => r.status === 'valid').slice(0, 15) });
}));
app.post('/api/imports/:id/confirm', needLogin, ah(async (req, res) => res.json(await commitImport(+req.params.id, req.session.user, req))));
app.delete('/api/imports/:id', needLogin, ah(async (req, res) => {
  const r = await q("UPDATE imports SET status='cancelled' WHERE id=? AND teacher_id=? AND status='preview'", [+req.params.id, req.session.user.id]);
  res.json({ ok: true });
}));

const ownImport = async (req) => {
  const [i] = await q('SELECT * FROM imports WHERE id=?', [+req.params.id]);
  if (!i || (req.session.user.role !== 'admin' && i.teacher_id !== req.session.user.id)) throw bad('Not found.', 404);
  return i;
};
app.get('/api/imports/:id/errors', needLogin, ah(async (req, res) => {
  const i = await ownImport(req), buf = await buildErrorReport(JSON.parse(i.preview_json));
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="import_${i.id}_errors.xlsx"` }).send(Buffer.from(buf));
}));
app.get('/api/imports', needLogin, ah(async (req, res) => {
  const u = req.session.user, admin = u.role === 'admin';
  res.json(await q(`SELECT i.id,i.status,i.original_name,i.created_at,i.submitted_at,i.total_students,i.valid_count,i.invalid_count,i.missing_count,i.duplicate_count,i.saved_count,(i.conflict_json IS NOT NULL) has_conflicts,
    u.full_name teacher,e.name exam,CONCAT(g.name,' ',c.name) class_name,s.name subject FROM imports i JOIN users u ON u.id=i.teacher_id JOIN exams e ON e.id=i.exam_id JOIN classes c ON c.id=i.class_id JOIN grades g ON g.id=c.grade_id JOIN subjects s ON s.id=i.subject_id
    WHERE i.status<>'preview' ${admin ? '' : 'AND i.teacher_id=?'} ORDER BY i.id DESC LIMIT 200`, admin ? [] : [u.id]));
}));

// ---------- Admin: template configuration ----------
app.get('/api/admin/exam-subjects', needAdmin, ah(async (req, res) => res.json(await q('SELECT es.*,g.name grade,s.name subject FROM exam_subjects es JOIN grades g ON g.id=es.grade_id JOIN subjects s ON s.id=es.subject_id WHERE es.exam_id=? ORDER BY g.name,s.name', [+req.query.exam_id]))));
app.put('/api/admin/exam-subjects', needAdmin, ah(async (req, res) => {
  const b = req.body, max = Number(b.max_marks), pass = Number(b.pass_marks);
  if (!(max > 0 && max <= 1000) || !(pass >= 0 && pass <= max)) throw bad('Invalid maximum / pass marks.');
  await q('INSERT INTO exam_subjects(exam_id,grade_id,subject_id,max_marks,pass_marks,is_compulsory) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE max_marks=VALUES(max_marks),pass_marks=VALUES(pass_marks),is_compulsory=VALUES(is_compulsory)',
    [+b.exam_id, +b.grade_id, +b.subject_id, max, pass, b.is_compulsory ? 1 : 0]);
  await audit(req.session.user.id, 'CONFIG_CHANGED', JSON.stringify(b), req); res.json({ ok: true });
}));
app.delete('/api/admin/exam-subjects', needAdmin, ah(async (req, res) => {
  await q('DELETE FROM exam_subjects WHERE exam_id=? AND grade_id=? AND subject_id=?', [+req.query.exam_id, +req.query.grade_id, +req.query.subject_id]);
  await audit(req.session.user.id, 'CONFIG_DELETED', JSON.stringify(req.query), req); res.json({ ok: true });
}));

// ---------- Admin: view files, approve / reject, overwrite approved marks ----------
app.get('/api/admin/imports/:id/file', needAdmin, ah(async (req, res) => {
  const i = await ownImport(req);
  await audit(req.session.user.id, 'FILE_VIEWED', `import ${i.id}`, req);
  res.download(path.join(UPLOAD_DIR, path.basename(i.stored_name)), i.original_name);
}));
app.post('/api/admin/imports/:id/review', needAdmin, ah(async (req, res) => {
  const { action, overwrite, note } = req.body, id = +req.params.id, uid = req.session.user.id, conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [[imp]] = await conn.query('SELECT * FROM imports WHERE id=? FOR UPDATE', [id]);
    if (!imp || imp.status !== 'pending') throw bad('Only pending imports can be reviewed.');
    if (action === 'approve') {
      await conn.query("UPDATE marks SET status='approved',approved_by=?,approved_at=NOW() WHERE import_id=? AND status='pending'", [uid, id]);
      if (overwrite && imp.conflict_json) for (const r of JSON.parse(imp.conflict_json))
        await conn.query(`UPDATE marks SET marks=?,absent=?,status='approved',import_id=?,uploaded_by=?,uploaded_at=NOW(),approved_by=?,approved_at=NOW() WHERE exam_id=? AND student_id=? AND subject_id=?`,
          [r.marks ?? null, r.absent ? 1 : 0, id, imp.teacher_id, uid, imp.exam_id, r.student_id, imp.subject_id]);
      await conn.query("UPDATE imports SET status='approved',reviewed_by=?,reviewed_at=NOW(),review_note=? WHERE id=?", [uid, String(note || '').slice(0, 250), id]);
    } else if (action === 'reject') {
      await conn.query("UPDATE marks SET status='rejected' WHERE import_id=? AND status='pending'", [id]);
      await conn.query("UPDATE imports SET status='rejected',reviewed_by=?,reviewed_at=NOW(),review_note=? WHERE id=?", [uid, String(note || '').slice(0, 250), id]);
    } else throw bad('Unknown action.');
    await audit(uid, `IMPORT_${action.toUpperCase()}`, `import ${id} overwrite=${!!overwrite}`, req, conn);
    await conn.commit(); res.json({ ok: true });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

// ---------- Admin: optional bulk multi-subject upload (each file validated separately) ----------
app.post('/api/admin/bulk-upload', needAdmin, upload.array('files', 30), ah(async (req, res) => {
  if (!req.files || !req.files.length) throw bad('Choose one or more .xlsx files.');
  const results = [];
  for (const f of req.files) {
    try {
      const a = await analyze(f.buffer, req.session.user, null);
      const id = await storePreview(a, req.session.user, f);
      const c = await commitImport(id, req.session.user, req);
      results.push({ file: f.originalname, ok: true, import_id: id, subject: a.ctx.subject.name, cls: `${a.ctx.cls.grade} ${a.ctx.cls.name}`, summary: a.summary, saved: c.saved, blocked: c.blocked });
    } catch (e) { results.push({ file: f.originalname, ok: false, error: e.message }); }
  }
  await audit(req.session.user.id, 'BULK_UPLOAD', `${results.length} files`, req);
  res.json(results);
}));
app.get('/api/admin/audit', needAdmin, ah(async (req, res) => res.json(await q('SELECT a.id,a.action,a.details,a.ip,a.created_at,u.username FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300'))));

// ---------- Admin: data management (years, grades, classes, subjects, teachers, assignments, students, exams) ----------
const S = (v, max = 100) => { v = String(v ?? '').trim(); if (!v || v.length > max) throw bad('A required field is empty or too long.'); return v; };
const ID = v => { v = +v; if (!Number.isInteger(v) || v < 1) throw bad('Please select all required options.'); return v; };
const D = t => id => [[`DELETE FROM ${t} WHERE id=?`, [id]]];
const CL = "CONCAT(g.name,' ',c.name,' (',y.name,')')";
const ENT = {
  years: { list: 'SELECT id,name FROM academic_years ORDER BY name DESC', add: b => ['INSERT INTO academic_years(name) VALUES (?)', [S(b.name, 20)]], del: D('academic_years') },
  terms: { list: 'SELECT id,name FROM terms ORDER BY id', add: b => ['INSERT INTO terms(name) VALUES (?)', [S(b.name, 30)]], del: D('terms') },
  grades: { list: 'SELECT id,name FROM grades ORDER BY name', add: b => ['INSERT INTO grades(name) VALUES (?)', [S(b.name, 20)]], del: D('grades') },
  subjects: { list: 'SELECT id,name FROM subjects ORDER BY name', add: b => ['INSERT INTO subjects(name) VALUES (?)', [S(b.name, 80)]], del: D('subjects') },
  classes: { list: `SELECT c.id,${CL} name FROM classes c JOIN grades g ON g.id=c.grade_id JOIN academic_years y ON y.id=c.year_id ORDER BY y.name DESC,g.name,c.name`,
    add: b => ['INSERT INTO classes(year_id,grade_id,name) VALUES (?,?,?)', [ID(b.year_id), ID(b.grade_id), S(b.name, 20)]], del: D('classes') },
  teachers: { list: "SELECT id,full_name name,username FROM users WHERE role='teacher' AND active=1 ORDER BY full_name",
    add: async b => { const u = S(b.username, 50), p = String(b.password || ''); if (!/^[A-Za-z0-9._-]{3,50}$/.test(u)) throw bad('Username: 3-50 letters, digits, . _ -'); if (p.length < 8) throw bad('Password must be at least 8 characters.');
      return ["INSERT INTO users(username,password_hash,full_name,role) VALUES (?,?,?,'teacher')", [u, await bcrypt.hash(p, 12), S(b.name, 100)]]; },
    del: id => [["UPDATE users SET active=0 WHERE id=? AND role='teacher'", [id]], ['DELETE FROM teacher_assignments WHERE teacher_id=?', [id]]] },
  assignments: { list: `SELECT CONCAT(ta.teacher_id,'-',ta.class_id,'-',ta.subject_id) id,u.full_name teacher,${CL} class_name,s.name subject FROM teacher_assignments ta JOIN users u ON u.id=ta.teacher_id JOIN classes c ON c.id=ta.class_id JOIN grades g ON g.id=c.grade_id JOIN academic_years y ON y.id=c.year_id JOIN subjects s ON s.id=ta.subject_id WHERE u.active=1 ORDER BY u.full_name,y.name DESC,g.name,c.name,s.name`,
    add: b => ["INSERT IGNORE INTO teacher_assignments(teacher_id,class_id,subject_id) SELECT u.id,?,? FROM users u WHERE u.id=? AND u.role='teacher'", [ID(b.class_id), ID(b.subject_id), ID(b.teacher_id)]],
    del: id => { const [t, c, s] = id.split('-').map(Number); return [['DELETE FROM teacher_assignments WHERE teacher_id=? AND class_id=? AND subject_id=?', [t, c, s]]]; } },
  students: { list: f => [`SELECT s.id,s.student_no,s.full_name name,${CL} class_name FROM students s JOIN classes c ON c.id=s.class_id JOIN grades g ON g.id=c.grade_id JOIN academic_years y ON y.id=c.year_id WHERE s.active=1 ${f.class_id ? 'AND s.class_id=?' : ''} ORDER BY s.class_id,s.student_no LIMIT 1000`, f.class_id ? [+f.class_id] : []],
    add: b => ['INSERT INTO students(student_no,full_name,class_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE full_name=VALUES(full_name),active=1', [S(b.student_no, 30), S(b.name, 150), ID(b.class_id)]],
    del: id => [['UPDATE students SET active=0 WHERE id=?', [id]]] },
  exams: { list: 'SELECT e.id,e.name,y.name year,t.name term FROM exams e JOIN academic_years y ON y.id=e.year_id JOIN terms t ON t.id=e.term_id ORDER BY e.id DESC',
    add: b => ['INSERT INTO exams(year_id,term_id,name) VALUES (?,?,?)', [ID(b.year_id), ID(b.term_id), S(b.name)]],
    after: (b, r) => b.autoconfig ? q('INSERT IGNORE INTO exam_subjects(exam_id,grade_id,subject_id) SELECT ?,g.id,s.id FROM grades g CROSS JOIN subjects s', [r.insertId]) : null,
    del: id => [['DELETE FROM exam_subjects WHERE exam_id=?', [id]], ['DELETE FROM exams WHERE id=?', [id]]] }
};
// ---------- Grading scale ----------
ENT.grading = { list: 'SELECT id,grade name,min_marks FROM grade_scales ORDER BY min_marks DESC',
  add: b => { const m = Number(b.min_marks); if (!(m >= 0 && m <= 100)) throw bad('Minimum percentage must be 0-100.'); return ['INSERT INTO grade_scales(grade,min_marks) VALUES (?,?)', [S(b.name, 5), m]]; }, del: D('grade_scales') };

// ---------- Student portal (Student ID + PIN; a student only ever sees their own approved results) ----------
const needStudent = (req, res, next) => req.session.student ? next() : res.status(401).json({ error: 'Please log in.' });
app.post('/api/student/login', rateLimit({ windowMs: 15 * 60e3, max: 100 }), ah(async (req, res) => {
  const no = String(req.body.student_no || '').trim(), pin = String(req.body.pin || '');
  const [a] = await q('SELECT *,(locked_until IS NOT NULL AND locked_until>NOW()) locked FROM student_logins WHERE student_no=?', [no]);
  const fail = () => bad('Invalid Student ID or PIN.', 401);
  if (!a) { await audit(null, 'STUDENT_LOGIN_FAILED', no, req); throw fail(); }
  if (a.locked) throw bad('Too many wrong attempts. Please try again in 15 minutes.', 429);
  if (!(await bcrypt.compare(pin, a.pin_hash))) {
    await q('UPDATE student_logins SET failed_count=failed_count+1,locked_until=IF(failed_count>=5,DATE_ADD(NOW(),INTERVAL 15 MINUTE),locked_until) WHERE student_no=?', [no]);
    await audit(null, 'STUDENT_LOGIN_FAILED', no, req); throw fail();
  }
  const [st] = await q('SELECT full_name FROM students WHERE student_no=? AND active=1 ORDER BY id DESC LIMIT 1', [no]);
  if (!st) throw bad('This account is not active. Please contact the school.', 403);
  await q('UPDATE student_logins SET failed_count=0,locked_until=NULL,last_login=NOW() WHERE student_no=?', [no]);
  await new Promise((ok, nope) => req.session.regenerate(e => e ? nope(e) : ok()));
  req.session.student = { no, name: st.full_name };
  await audit(null, 'STUDENT_LOGIN', no, req);
  res.json({ role: 'student', name: st.full_name, student_no: no, school: SCHOOL });
}));

const gradeOf = (pct, scale) => (scale.find(s => pct >= Number(s.min_marks)) || scale[scale.length - 1] || { grade: '-' }).grade;
// Results appear only when EVERY active student in the class has an approved mark for EVERY compulsory subject.
// Total/average/rank use compulsory subjects; a student absent in a compulsory subject is not ranked. Ties: 1,2,2,4.
async function examResult(st, e, scale) {
  const subs = await q('SELECT es.subject_id,s.name subject,es.max_marks,es.pass_marks,es.is_compulsory FROM exam_subjects es JOIN subjects s ON s.id=es.subject_id WHERE es.exam_id=? AND es.grade_id=? ORDER BY es.is_compulsory DESC,s.name', [e.id, st.grade_id]);
  const comp = subs.filter(x => x.is_compulsory); if (!comp.length) return null;
  const base = { exam: e.name, term: e.term };
  const ids = (await q('SELECT id FROM students WHERE class_id=? AND active=1', [st.class_id])).map(x => x.id);
  const rows = await q("SELECT student_id,subject_id,marks,absent FROM marks WHERE exam_id=? AND status='approved' AND student_id IN (?)", [e.id, ids]);
  const by = new Map(rows.map(m => [`${m.student_id}-${m.subject_id}`, m]));
  if (!comp.every(c => ids.every(id => by.has(`${id}-${c.subject_id}`)))) return { ...base, complete: false };
  const tot = ids.map(id => { let t = 0, ab = false; for (const c of comp) { const m = by.get(`${id}-${c.subject_id}`); if (m.absent) ab = true; else t += Number(m.marks); } return { id, t, ab }; });
  const ranked = tot.filter(x => !x.ab).sort((a, b) => b.t - a.t); ranked.forEach((x, i) => { x.rank = i && x.t === ranked[i - 1].t ? ranked[i - 1].rank : i + 1; });
  const me = tot.find(x => x.id === st.id), maxTotal = comp.reduce((a, c) => a + Number(c.max_marks), 0), avg = me.ab ? null : me.t / maxTotal * 100;
  const subjects = subs.map(s => { const m = by.get(`${st.id}-${s.subject_id}`); if (!m) return null; const ab = !!m.absent, mk = ab ? null : Number(m.marks);
    return { subject: s.subject, compulsory: !!s.is_compulsory, marks: mk, max: Number(s.max_marks), absent: ab, grade: ab ? 'AB' : gradeOf(mk / s.max_marks * 100, scale), passed: !ab && mk >= Number(s.pass_marks) }; }).filter(Boolean);
  return { ...base, complete: true, subjects, total: me.ab ? null : me.t, max_total: maxTotal, average: avg == null ? null : Math.round(avg * 100) / 100, overall_grade: avg == null ? '-' : gradeOf(avg, scale), rank: me.ab ? null : me.rank, ranked_count: ranked.length, absent_any: me.ab };
}
app.get('/api/student/results', needStudent, ah(async (req, res) => {
  const scale = await q('SELECT grade,min_marks FROM grade_scales ORDER BY min_marks DESC'), out = [];
  const sts = await q('SELECT s.id,s.class_id,c.name class_name,c.grade_id,c.year_id,g.name grade,y.name year FROM students s JOIN classes c ON c.id=s.class_id JOIN grades g ON g.id=c.grade_id JOIN academic_years y ON y.id=c.year_id WHERE s.student_no=? AND s.active=1 ORDER BY y.name DESC', [req.session.student.no]);
  for (const st of sts) {
    const exams = await q('SELECT e.id,e.name,t.name term FROM exams e JOIN terms t ON t.id=e.term_id WHERE e.year_id=? ORDER BY e.id', [st.year_id]), list = [];
    for (const e of exams) { const r = await examResult(st, e, scale); if (r) list.push(r); }
    out.push({ grade: st.grade, class_name: st.class_name, year: st.year, exams: list });
  }
  res.json(out);
}));

// Admin: issue login PINs (shown ONCE in a downloadable sheet; only hashes are stored)
const newPin = () => String(crypto.randomInt(100000, 1000000));
app.post('/api/admin/student-pins', needAdmin, ah(async (req, res) => {
  const classId = ID(req.body.class_id), reset = !!req.body.reset;
  const sts = await q('SELECT student_no,full_name FROM students WHERE class_id=? AND active=1 ORDER BY student_no', [classId]);
  if (!sts.length) throw bad('No students in this class.');
  const have = new Set((await q('SELECT student_no FROM student_logins WHERE student_no IN (?)', [sts.map(s => s.student_no)])).map(x => x.student_no));
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Student PINs'); ws.columns = [{ header: 'Student ID', width: 16 }, { header: 'Student Name', width: 36 }, { header: 'PIN', width: 12 }]; ws.getRow(1).font = { name: 'Arial', bold: true };
  let n = 0;
  for (const s of sts) {
    if (have.has(s.student_no) && !reset) continue; const pin = newPin();
    await q('INSERT INTO student_logins(student_no,pin_hash) VALUES (?,?) ON DUPLICATE KEY UPDATE pin_hash=VALUES(pin_hash),failed_count=0,locked_until=NULL', [s.student_no, await bcrypt.hash(pin, 10)]);
    ws.addRow([s.student_no, s.full_name, pin]); n++;
  }
  if (!n) throw bad('All students already have PINs. Tick "reset all PINs" to issue new ones.');
  await audit(req.session.user.id, 'PINS_ISSUED', `class ${classId}: ${n} PINs`, req);
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="student_pins.xlsx"' }).send(Buffer.from(await wb.xlsx.writeBuffer()));
}));
app.post('/api/admin/student-pin', needAdmin, ah(async (req, res) => {
  const no = S(req.body.student_no, 30); if (!(await q('SELECT 1 FROM students WHERE student_no=? AND active=1', [no])).length) throw bad('Student not found.', 404);
  const pin = newPin();
  await q('INSERT INTO student_logins(student_no,pin_hash) VALUES (?,?) ON DUPLICATE KEY UPDATE pin_hash=VALUES(pin_hash),failed_count=0,locked_until=NULL', [no, await bcrypt.hash(pin, 10)]);
  await audit(req.session.user.id, 'PIN_RESET', no, req); res.json({ pin });
}));

const entity = req => ENT[req.params.e] || (() => { throw bad('Unknown data type.', 404); })();
app.get('/api/admin/data/:e', needAdmin, ah(async (req, res) => { const e = entity(req), [sql, p] = typeof e.list === 'function' ? e.list(req.query) : [e.list, []]; res.json(await q(sql, p)); }));
app.post('/api/admin/data/:e', needAdmin, ah(async (req, res) => {
  const e = entity(req), b = req.body || {}, [sql, p] = await e.add(b), [r] = await pool.query(sql, p);
  if (e.after) await e.after(b, r);
  await audit(req.session.user.id, 'DATA_ADDED', `${req.params.e}: ${b.name || b.username || b.student_no || ''}`, req); res.json({ ok: true });
}));
app.delete('/api/admin/data/:e', needAdmin, ah(async (req, res) => {
  const e = entity(req), conn = await pool.getConnection();
  try { await conn.beginTransaction(); for (const [sql, p] of e.del(String(req.query.id || ''))) await conn.query(sql, p); await conn.commit(); }
  catch (x) { await conn.rollback(); throw x; } finally { conn.release(); }
  await audit(req.session.user.id, 'DATA_REMOVED', `${req.params.e}: ${req.query.id}`, req); res.json({ ok: true });
}));
app.post('/api/admin/teachers/:id/password', needAdmin, ah(async (req, res) => {
  const p = String(req.body.password || ''); if (p.length < 8) throw bad('Password must be at least 8 characters.');
  await q("UPDATE users SET password_hash=? WHERE id=? AND role='teacher'", [await bcrypt.hash(p, 12), +req.params.id]);
  await audit(req.session.user.id, 'PASSWORD_RESET', `teacher ${req.params.id}`, req); res.json({ ok: true });
}));

// Bulk student import from Excel (one class at a time)
app.get('/api/admin/students-template', needAdmin, ah(async (req, res) => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Students'), n = wb.addWorksheet('Instructions');
  ws.columns = [{ header: 'Student ID', width: 18 }, { header: 'Student Name', width: 40 }]; ws.getRow(1).font = { name: 'Arial', bold: true }; ws.getColumn(1).numFmt = '@';
  n.getColumn(1).width = 100; n.getCell('A1').value = 'Type Student ID and Student Name from row 2 of the Students sheet. Select the class in the system when uploading. Existing IDs are updated, new IDs are added.';
  res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="students_template.xlsx"' }).send(Buffer.from(await wb.xlsx.writeBuffer()));
}));
app.post('/api/admin/students-import', needAdmin, upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw bad('Choose an .xlsx file.');
  const classId = ID(req.body.class_id); if (!(await q('SELECT 1 FROM classes WHERE id=?', [classId])).length) throw bad('Invalid class.');
  if (req.file.buffer.includes(Buffer.from('vbaProject'))) throw bad('Files containing macros are not accepted.');
  const wb = new ExcelJS.Workbook(); try { await wb.xlsx.load(req.file.buffer); } catch { throw bad('The Excel file is unreadable.'); }
  const ws = wb.worksheets[0]; if (!ws || ws.rowCount > 2001) throw bad('Empty sheet or too many rows (max 2000).');
  const cell = (r, c) => { let v = ws.getCell(r, c).value; if (v && typeof v === 'object') v = v.result ?? v.text ?? (v.richText || []).map(t => t.text).join(''); return String(v ?? '').trim(); };
  const rows = [], errs = [], seen = new Set();
  for (let r = 2; r <= ws.rowCount; r++) {
    const no = cell(r, 1), nm = cell(r, 2); if (!no && !nm) continue;
    if (!no || !nm || no.length > 30 || nm.length > 150) { errs.push(`Row ${r}: missing or invalid Student ID / Name`); continue; }
    if (seen.has(no)) { errs.push(`Row ${r}: duplicate ID ${no} in file - skipped`); continue; }
    seen.add(no); rows.push([no, nm, classId]);
  }
  const conn = await pool.getConnection(); let added = 0;
  try { await conn.beginTransaction();
    for (const r of rows) { const [x] = await conn.query('INSERT INTO students(student_no,full_name,class_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE full_name=VALUES(full_name),active=1', r); if (x.affectedRows === 1) added++; }
    await conn.commit(); } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await audit(req.session.user.id, 'STUDENTS_IMPORTED', `class ${classId}: ${added} added, ${rows.length - added} updated`, req);
  res.json({ added, updated: rows.length - added, errors: errs.slice(0, 50) });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) err = bad(err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 5 MB).' : err.message);
  if (err.code === 'ER_DUP_ENTRY') err = bad('This record already exists.', 409);
  else if (err.code === 'ER_ROW_IS_REFERENCED_2') err = bad('Cannot remove: this record is already in use (marks, classes or exams depend on it).', 409);
  else if (err.code === 'ER_NO_REFERENCED_ROW_2') err = bad('Invalid selection.');
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error.' });
});
app.listen(process.env.PORT || 3000, () => console.log(`${SCHOOL} marks system on http://localhost:${process.env.PORT || 3000}`));
