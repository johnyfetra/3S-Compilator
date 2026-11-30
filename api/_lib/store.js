'use strict';
// Stockage des devoirs et des réglages.
//   - FileStore : un fichier JSON (développement, ou serveur de l'école sans base de données).
//   - PgStore   : PostgreSQL, choisi automatiquement si DATABASE_URL est défini (Vercel, production).
// Les deux exposent exactement les mêmes méthodes (réglages, devoirs, professeurs, élèves, épreuves, copies).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_SETTINGS = {
  classes: ['6ème', '5ème', '4ème', '3ème', 'Seconde', 'Première', 'Terminale'],
  bimestres: ['Bimestre I', 'Bimestre II', 'Bimestre III', 'Bimestre IV', 'Bimestre V', 'Bimestre VI'],
};

const newId = () => crypto.randomUUID();
const publicTeacher = ({ passwordHash, sessionVersion, ...t }) => t;
const publicStudent = ({ id, name, className }) => ({ id, name, className });
const byName = (a, b) => a.name.localeCompare(b.name, 'fr');
const meta = ({ studentId, className, bimestre, lang, updatedAt }) => ({ studentId: studentId || null, className, bimestre, lang, updatedAt });
const hash = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Résumé sans le code (liste du tableau de bord).
const summary = ({ code, stdin, tokenHash, ...rest }) => ({ ...rest, lines: code.split('\n').length });

function matches(s, f) {
  if (f.className && s.className !== f.className) return false;
  if (f.studentId && s.studentId !== f.studentId) return false;
  if (f.bimestre && s.bimestre !== f.bimestre) return false;
  if (f.lang && s.lang !== f.lang) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    if (!s.student.toLowerCase().includes(q) && !s.title.toLowerCase().includes(q)) return false;
  }
  return true;
}

class FileStore {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve(); // écritures l'une après l'autre
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return { settings: DEFAULT_SETTINGS, submissions: [], teachers: [], students: [], assessments: [], attempts: [] };
    }
  }

  // Écriture atomique : fichier temporaire puis renommage (pas de fichier à moitié écrit).
  mutate(fn) {
    const run = this.queue.then(() => {
      const db = this.read();
      const result = fn(db);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async getSettings() { return this.read().settings; }

  saveSettings(settings) {
    return this.mutate((db) => { db.settings = settings; return settings; });
  }

  createSubmission(data) {
    const token = crypto.randomBytes(24).toString('base64url');
    const now = new Date().toISOString();
    const s = { id: newId(), ...data, tokenHash: hash(token), createdAt: now, updatedAt: now };
    return this.mutate((db) => { db.submissions.push(s); return { ...summary(s), editToken: token }; });
  }

  updateSubmission(id, token, data) {
    return this.mutate((db) => {
      const s = db.submissions.find((x) => x.id === id);
      if (!s || s.tokenHash !== hash(token)) return null;
      Object.assign(s, data, { updatedAt: new Date().toISOString() });
      return summary(s);
    });
  }

  async listSubmissions(filter) {
    return this.read().submissions.filter((s) => matches(s, filter))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(summary);
  }

  // Champs utiles aux statistiques (sans le code), tous les exercices.
  async submissionMeta() {
    return this.read().submissions.map(meta);
  }

  async getSubmission(id) {
    const s = this.read().submissions.find((x) => x.id === id);
    if (!s) return null;
    const { tokenHash, ...rest } = s;
    return rest;
  }

  deleteSubmission(id) {
    return this.mutate((db) => {
      const before = db.submissions.length;
      db.submissions = db.submissions.filter((s) => s.id !== id);
      return db.submissions.length < before;
    });
  }

  // ---- Professeurs : { id, username, name, classes, passwordHash, sessionVersion }
  async listTeachers() {
    return (this.read().teachers || []).map(publicTeacher).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  async getTeacher(id) {
    return (this.read().teachers || []).find((t) => t.id === id) || null;
  }

  async findTeacher(username) {
    const u = username.toLowerCase();
    return (this.read().teachers || []).find((t) => t.username === u) || null;
  }

  createTeacher(data) {
    return this.mutate((db) => {
      db.teachers = db.teachers || [];
      if (db.teachers.some((t) => t.username === data.username)) return null;
      const t = { id: newId(), ...data, sessionVersion: 1, createdAt: new Date().toISOString() };
      db.teachers.push(t);
      return publicTeacher(t);
    });
  }

  updateTeacher(id, data) {
    return this.mutate((db) => {
      const t = (db.teachers || []).find((x) => x.id === id);
      if (!t) return null;
      Object.assign(t, data);
      if (data.passwordHash) t.sessionVersion += 1; // nouveau mot de passe : anciennes sessions fermées
      return publicTeacher(t);
    });
  }

  deleteTeacher(id) {
    return this.mutate((db) => {
      const before = (db.teachers || []).length;
      db.teachers = (db.teachers || []).filter((t) => t.id !== id);
      return db.teachers.length < before;
    });
  }

  // ---- Élèves (liste tenue par les enseignants) : { id, name, className }
  async listStudents(className) {
    return (this.read().students || []).filter((x) => !className || x.className === className)
      .map(publicStudent).sort(byName);
  }

  async getStudent(id) {
    const x = (this.read().students || []).find((st) => st.id === id);
    return x ? publicStudent(x) : null;
  }

  // Ajoute les noms absents de la classe (sans tenir compte des majuscules) ; retourne les ajoutés.
  addStudents(className, names) {
    return this.mutate((db) => {
      db.students = db.students || [];
      const taken = new Set(db.students.filter((x) => x.className === className).map((x) => x.name.toLowerCase()));
      const added = [];
      for (const name of names) {
        if (taken.has(name.toLowerCase())) continue;
        taken.add(name.toLowerCase());
        const x = { id: newId(), name, className, createdAt: new Date().toISOString() };
        db.students.push(x);
        added.push(publicStudent(x));
      }
      return added;
    });
  }

  renameStudent(id, name) {
    return this.mutate((db) => {
      const list = db.students || [];
      const x = list.find((st) => st.id === id);
      if (!x) return null;
      if (list.some((st) => st.id !== id && st.className === x.className && st.name.toLowerCase() === name.toLowerCase())) return false;
      x.name = name;
      for (const sub of db.submissions) if (sub.studentId === id) sub.student = name;
      return publicStudent(x);
    });
  }

  deleteStudent(id) {
    return this.mutate((db) => {
      const before = (db.students || []).length;
      db.students = (db.students || []).filter((x) => x.id !== id);
      return db.students.length < before;
    });
  }

  // ---- Épreuves (devoir, DS, examen) découpées en exercices, et copies des élèves
  async listAssessments() {
    return (this.read().assessments || []).slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getAssessment(id) {
    return (this.read().assessments || []).find((x) => x.id === id) || null;
  }

  createAssessment(data) {
    return this.mutate((db) => {
      db.assessments = db.assessments || [];
      const a = { id: newId(), ...data, createdAt: new Date().toISOString() };
      db.assessments.push(a);
      return a;
    });
  }

  updateAssessment(id, data) {
    return this.mutate((db) => {
      const a = (db.assessments || []).find((x) => x.id === id);
      if (!a) return null;
      Object.assign(a, data);
      return a;
    });
  }

  // Les copies de l'épreuve sont supprimées avec elle.
  deleteAssessment(id) {
    return this.mutate((db) => {
      const before = (db.assessments || []).length;
      db.assessments = (db.assessments || []).filter((x) => x.id !== id);
      db.attempts = (db.attempts || []).filter((x) => x.assessmentId !== id);
      return db.assessments.length < before;
    });
  }

  async listAttempts(filter) {
    return (this.read().attempts || [])
      .filter((x) => (!filter.assessmentId || x.assessmentId === filter.assessmentId) && (!filter.studentId || x.studentId === filter.studentId))
      .sort((a, b) => a.student.localeCompare(b.student, 'fr'));
  }

  async getAttempt(id) {
    return (this.read().attempts || []).find((x) => x.id === id) || null;
  }

  // null : l'élève a déjà remis sa copie (une seule copie par élève et par épreuve).
  createAttempt(data) {
    return this.mutate((db) => {
      db.attempts = db.attempts || [];
      if (db.attempts.some((x) => x.assessmentId === data.assessmentId && x.studentId === data.studentId)) return null;
      const t = { id: newId(), ...data, override: null, submittedAt: new Date().toISOString() };
      db.attempts.push(t);
      return t;
    });
  }

  // patch : { grade } et/ou { override }
  updateAttempt(id, patch) {
    return this.mutate((db) => {
      const t = (db.attempts || []).find((x) => x.id === id);
      if (!t) return null;
      Object.assign(t, patch);
      return t;
    });
  }

  deleteAttempt(id) {
    return this.mutate((db) => {
      const before = (db.attempts || []).length;
      db.attempts = (db.attempts || []).filter((x) => x.id !== id);
      return db.attempts.length < before;
    });
  }
}

class PgStore {
  constructor(url) {
    const postgres = require('postgres');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
    // Les paramètres d'URL (sslmode, supa…) seraient envoyés au serveur comme options de
    // connexion et le pooler Supabase coupe alors la connexion : SSL est réglé ci-dessous.
    url = url.split('?')[0];
    this.sql = postgres(url, {
      max: 3,
      idle_timeout: 20,
      ssl: local ? false : 'require',
      // Pooler en mode transaction (Supabase, port 6543) : pas de requêtes préparées.
      prepare: !/:6543\//.test(url),
    });
    this.ready = null;
  }

  init() {
    if (!this.ready) {
      const sql = this.sql;
      this.ready = (async () => {
        await sql`CREATE TABLE IF NOT EXISTS settings (id int PRIMARY KEY, data jsonb NOT NULL)`;
        await sql`CREATE TABLE IF NOT EXISTS submissions (
          id uuid PRIMARY KEY,
          student text NOT NULL,
          class_name text NOT NULL,
          bimestre text NOT NULL,
          title text NOT NULL,
          lang text NOT NULL,
          code text NOT NULL,
          stdin text NOT NULL DEFAULT '',
          token_hash text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`;
        await sql`CREATE INDEX IF NOT EXISTS submissions_class_idx ON submissions (class_name, bimestre)`;
        await sql`ALTER TABLE submissions ADD COLUMN IF NOT EXISTS student_id uuid`;
        await sql`CREATE TABLE IF NOT EXISTS students (
          id uuid PRIMARY KEY,
          class_name text NOT NULL,
          name text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        )`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS students_class_name_idx ON students (class_name, lower(name))`;
        await sql`CREATE TABLE IF NOT EXISTS teachers (
          id uuid PRIMARY KEY,
          username text NOT NULL UNIQUE,
          name text NOT NULL,
          classes jsonb NOT NULL DEFAULT '[]',
          password_hash text NOT NULL,
          session_version int NOT NULL DEFAULT 1,
          created_at timestamptz NOT NULL DEFAULT now()
        )`;
        await sql`CREATE TABLE IF NOT EXISTS assessments (
          id uuid PRIMARY KEY,
          title text NOT NULL,
          kind text NOT NULL,
          class_name text NOT NULL,
          teacher_id uuid,
          lang text NOT NULL,
          scale int NOT NULL,
          instructions text NOT NULL DEFAULT '',
          exercises jsonb NOT NULL,
          open boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now()
        )`;
        await sql`ALTER TABLE assessments ADD COLUMN IF NOT EXISTS published boolean NOT NULL DEFAULT false`;
        await sql`CREATE TABLE IF NOT EXISTS attempts (
          id uuid PRIMARY KEY,
          assessment_id uuid NOT NULL REFERENCES assessments (id) ON DELETE CASCADE,
          student_id uuid NOT NULL,
          student text NOT NULL,
          class_name text NOT NULL,
          answers jsonb NOT NULL,
          grade jsonb,
          override jsonb,
          submitted_at timestamptz NOT NULL DEFAULT now(),
          UNIQUE (assessment_id, student_id)
        )`;
        // RLS sans règle = tables fermées à l'API publique de Supabase (clé anon) ;
        // le serveur se connecte en propriétaire des tables et n'est pas concerné.
        for (const table of ['settings', 'submissions', 'teachers', 'students', 'assessments', 'attempts']) {
          await sql`ALTER TABLE ${sql(table)} ENABLE ROW LEVEL SECURITY`;
        }
      })();
      this.ready.catch(() => { this.ready = null; });
    }
    return this.ready;
  }

  static row(r) {
    return {
      id: r.id, studentId: r.student_id, student: r.student, className: r.class_name, bimestre: r.bimestre, title: r.title,
      lang: r.lang, code: r.code, stdin: r.stdin,
      createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async getSettings() {
    await this.init();
    const [r] = await this.sql`SELECT data FROM settings WHERE id = 1`;
    return r ? r.data : DEFAULT_SETTINGS;
  }

  async saveSettings(settings) {
    await this.init();
    await this.sql`INSERT INTO settings (id, data) VALUES (1, ${this.sql.json(settings)})
      ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`;
    return settings;
  }

  async createSubmission(d) {
    await this.init();
    const token = crypto.randomBytes(24).toString('base64url');
    const [r] = await this.sql`INSERT INTO submissions (id, student_id, student, class_name, bimestre, title, lang, code, stdin, token_hash)
      VALUES (${newId()}, ${d.studentId}, ${d.student}, ${d.className}, ${d.bimestre}, ${d.title}, ${d.lang}, ${d.code}, ${d.stdin}, ${hash(token)})
      RETURNING *`;
    return { ...summary(PgStore.row(r)), editToken: token };
  }

  async updateSubmission(id, token, d) {
    await this.init();
    // Le bimestre reste celui du premier envoi.
    const [r] = await this.sql`UPDATE submissions SET student_id = ${d.studentId}, student = ${d.student}, class_name = ${d.className},
      title = ${d.title}, lang = ${d.lang}, code = ${d.code}, stdin = ${d.stdin}, updated_at = now()
      WHERE id = ${id} AND token_hash = ${hash(token)} RETURNING *`;
    return r ? summary(PgStore.row(r)) : null;
  }

  async listSubmissions(f) {
    await this.init();
    const sql = this.sql;
    const q = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => '\\' + c)}%` : null;
    const rows = await sql`SELECT * FROM submissions WHERE true
      ${f.className ? sql`AND class_name = ${f.className}` : sql``}
      ${f.studentId ? sql`AND student_id = ${f.studentId}` : sql``}
      ${f.bimestre ? sql`AND bimestre = ${f.bimestre}` : sql``}
      ${f.lang ? sql`AND lang = ${f.lang}` : sql``}
      ${q ? sql`AND (student ILIKE ${q} OR title ILIKE ${q})` : sql``}
      ORDER BY updated_at DESC LIMIT 2000`;
    return rows.map((r) => summary(PgStore.row(r)));
  }

  async submissionMeta() {
    await this.init();
    const rows = await this.sql`SELECT student_id, class_name, bimestre, lang, updated_at FROM submissions`;
    return rows.map((r) => meta({ studentId: r.student_id, className: r.class_name, bimestre: r.bimestre, lang: r.lang, updatedAt: new Date(r.updated_at).toISOString() }));
  }

  async getSubmission(id) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM submissions WHERE id = ${id}`;
    return r ? PgStore.row(r) : null;
  }

  async deleteSubmission(id) {
    await this.init();
    const r = await this.sql`DELETE FROM submissions WHERE id = ${id}`;
    return r.count > 0;
  }

  static teacher(r) {
    return {
      id: r.id, username: r.username, name: r.name, classes: r.classes,
      passwordHash: r.password_hash, sessionVersion: r.session_version, createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async listTeachers() {
    await this.init();
    const rows = await this.sql`SELECT * FROM teachers ORDER BY name`;
    return rows.map((r) => publicTeacher(PgStore.teacher(r)));
  }

  async getTeacher(id) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM teachers WHERE id = ${id}`;
    return r ? PgStore.teacher(r) : null;
  }

  async findTeacher(username) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM teachers WHERE username = ${username.toLowerCase()}`;
    return r ? PgStore.teacher(r) : null;
  }

  async createTeacher(d) {
    await this.init();
    const [r] = await this.sql`INSERT INTO teachers (id, username, name, classes, password_hash)
      VALUES (${newId()}, ${d.username}, ${d.name}, ${this.sql.json(d.classes)}, ${d.passwordHash})
      ON CONFLICT (username) DO NOTHING RETURNING *`;
    return r ? publicTeacher(PgStore.teacher(r)) : null;
  }

  async updateTeacher(id, d) {
    await this.init();
    const sql = this.sql;
    const [r] = await sql`UPDATE teachers SET
      name = ${d.name}, classes = ${sql.json(d.classes)}
      ${d.passwordHash ? sql`, password_hash = ${d.passwordHash}, session_version = session_version + 1` : sql``}
      WHERE id = ${id} RETURNING *`;
    return r ? publicTeacher(PgStore.teacher(r)) : null;
  }

  async deleteTeacher(id) {
    await this.init();
    const r = await this.sql`DELETE FROM teachers WHERE id = ${id}`;
    return r.count > 0;
  }

  async listStudents(className) {
    await this.init();
    const sql = this.sql;
    const rows = await sql`SELECT * FROM students ${className ? sql`WHERE class_name = ${className}` : sql``}`;
    return rows.map(PgStore.student).sort(byName);
  }

  static student(r) {
    return { id: r.id, name: r.name, className: r.class_name };
  }

  async getStudent(id) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM students WHERE id = ${id}`;
    return r ? PgStore.student(r) : null;
  }

  async addStudents(className, names) {
    await this.init();
    const rows = names.map((name) => ({ id: newId(), class_name: className, name }));
    const added = await this.sql`INSERT INTO students ${this.sql(rows, 'id', 'class_name', 'name')}
      ON CONFLICT DO NOTHING RETURNING *`;
    return added.map(PgStore.student).sort(byName);
  }

  // null : élève introuvable ; false : ce nom existe déjà dans la classe.
  async renameStudent(id, name) {
    await this.init();
    try {
      return await this.sql.begin(async (sql) => {
        const [r] = await sql`UPDATE students SET name = ${name} WHERE id = ${id} RETURNING *`;
        if (!r) return null;
        await sql`UPDATE submissions SET student = ${name} WHERE student_id = ${id}`;
        return PgStore.student(r);
      });
    } catch (e) {
      if (e.code === '23505') return false; // index unique (classe, nom) : transaction annulée
      throw e;
    }
  }

  async deleteStudent(id) {
    await this.init();
    const r = await this.sql`DELETE FROM students WHERE id = ${id}`;
    return r.count > 0;
  }

  static assessment(r) {
    return {
      id: r.id, title: r.title, kind: r.kind, className: r.class_name, teacherId: r.teacher_id, lang: r.lang,
      scale: r.scale, instructions: r.instructions, exercises: r.exercises, open: r.open, published: r.published, createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async listAssessments() {
    await this.init();
    return (await this.sql`SELECT * FROM assessments ORDER BY created_at DESC`).map(PgStore.assessment);
  }

  async getAssessment(id) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM assessments WHERE id = ${id}`;
    return r ? PgStore.assessment(r) : null;
  }

  async createAssessment(d) {
    await this.init();
    const sql = this.sql;
    const [r] = await sql`INSERT INTO assessments (id, title, kind, class_name, teacher_id, lang, scale, instructions, exercises, open, published)
      VALUES (${newId()}, ${d.title}, ${d.kind}, ${d.className}, ${d.teacherId}, ${d.lang}, ${d.scale}, ${d.instructions}, ${sql.json(d.exercises)}, ${d.open}, ${d.published})
      RETURNING *`;
    return PgStore.assessment(r);
  }

  async updateAssessment(id, d) {
    await this.init();
    const sql = this.sql;
    const [r] = await sql`UPDATE assessments SET title = ${d.title}, kind = ${d.kind}, class_name = ${d.className}, teacher_id = ${d.teacherId},
      lang = ${d.lang}, scale = ${d.scale}, instructions = ${d.instructions}, exercises = ${sql.json(d.exercises)}, open = ${d.open}, published = ${d.published}
      WHERE id = ${id} RETURNING *`;
    return r ? PgStore.assessment(r) : null;
  }

  async deleteAssessment(id) {
    await this.init();
    const r = await this.sql`DELETE FROM assessments WHERE id = ${id}`;
    return r.count > 0;
  }

  static attempt(r) {
    return {
      id: r.id, assessmentId: r.assessment_id, studentId: r.student_id, student: r.student, className: r.class_name,
      answers: r.answers, grade: r.grade, override: r.override, submittedAt: new Date(r.submitted_at).toISOString(),
    };
  }

  async listAttempts(f) {
    await this.init();
    const sql = this.sql;
    const rows = await sql`SELECT * FROM attempts WHERE true
      ${f.assessmentId ? sql`AND assessment_id = ${f.assessmentId}` : sql``}
      ${f.studentId ? sql`AND student_id = ${f.studentId}` : sql``}`;
    return rows.map(PgStore.attempt).sort((a, b) => a.student.localeCompare(b.student, 'fr'));
  }

  async getAttempt(id) {
    await this.init();
    const [r] = await this.sql`SELECT * FROM attempts WHERE id = ${id}`;
    return r ? PgStore.attempt(r) : null;
  }

  async createAttempt(d) {
    await this.init();
    const sql = this.sql;
    const [r] = await sql`INSERT INTO attempts (id, assessment_id, student_id, student, class_name, answers, grade)
      VALUES (${newId()}, ${d.assessmentId}, ${d.studentId}, ${d.student}, ${d.className}, ${sql.json(d.answers)}, ${sql.json(d.grade)})
      ON CONFLICT (assessment_id, student_id) DO NOTHING RETURNING *`;
    return r ? PgStore.attempt(r) : null;
  }

  async updateAttempt(id, patch) {
    await this.init();
    const sql = this.sql;
    const [r] = await sql`UPDATE attempts SET
      grade = ${'grade' in patch ? sql.json(patch.grade) : sql`grade`},
      override = ${'override' in patch ? (patch.override ? sql.json(patch.override) : null) : sql`override`}
      WHERE id = ${id} RETURNING *`;
    return r ? PgStore.attempt(r) : null;
  }

  async deleteAttempt(id) {
    await this.init();
    const r = await this.sql`DELETE FROM attempts WHERE id = ${id}`;
    return r.count > 0;
  }
}

function createStore(env = process.env) {
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (url) return new PgStore(url);
  if (env.VERCEL) return null; // pas de disque persistant sur Vercel : une base est obligatoire
  return new FileStore(path.resolve(env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'db.json'));
}

module.exports = { createStore, FileStore, DEFAULT_SETTINGS };
