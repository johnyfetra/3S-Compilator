/*
 * Épreuves : outils partagés par le navigateur (window.ExamParse), la version bureau et les tests (require).
 *
 *   splitExercises(pages)          pages : [[ligne, ...], ...] -> { preamble, exercises: [{ title, statement }] }
 *   guessClass(text, classes)      la classe citée dans le sujet (ex. « TICE - Terminale ») ou ''
 *   guessLang(text)                langage cité dans le sujet, 'javascript' par défaut
 *   annotate(code, lang, notes)    code avec les remarques insérées en commentaires sous leur ligne
 *   copyText(assessment, copy)     copie complète (tous les exercices) en un seul fichier source
 */
(function (global) {
  'use strict';

  // « Exercice 3 », « 3 Exercice 3 (fonctions) », « EXERCICE 3 : », « Exo 3 - … »
  const HEADING = /^\s*(?:\d{1,2}\s+)?(?:exercices?|exo|ex\.)\s*n?°?\s*(\d{1,2})\b\s*[:.\-–—)]?\s*(.*)$/i;
  const PAGE_NO = /\bpage\s+\d+\s*(\/|sur)\s*\d+\b/i;

  const clean = (l) => l.replace(/\s+/g, ' ').trim();
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  // En-têtes et pieds de page : lignes avec « Page x / y », ou répétées sur plusieurs pages.
  function bodyLines(pages) {
    const seen = new Map();
    for (const page of pages) for (const l of new Set(page.map(clean))) seen.set(l, (seen.get(l) || 0) + 1);
    const repeated = (l) => pages.length > 1 && seen.get(l) > 1;
    return pages.flat().map(clean).filter((l) => l && !PAGE_NO.test(l) && !repeated(l));
  }

  // Lignes coupées par la mise en page : recollées, sauf après une fin de phrase ou avant une liste.
  function joinLines(lines) {
    let out = '';
    for (const l of lines) {
      if (!out) out = l;
      else if (/[.:;!?]$/.test(out) || /^([-•*–]|\d+[.)])\s/.test(l)) out += '\n' + l;
      else out += ' ' + l;
    }
    return out.trim();
  }

  function splitExercises(pages) {
    const lines = bodyLines(pages);
    const heads = [];
    lines.forEach((l, i) => {
      const m = HEADING.exec(l);
      if (m) heads.push({ i, n: Number(m[1]), rest: m[2].trim() });
    });
    if (!heads.length) return { preamble: [], exercises: [{ title: 'Exercice 1', statement: joinLines(lines) }] };

    const exercises = heads.map((h, k) => {
      let body = lines.slice(h.i + 1, k + 1 < heads.length ? heads[k + 1].i : lines.length);
      // Pastille numérotée affichée seule sur sa ligne, juste après le titre ou avant l'exercice suivant.
      if (body[0] === String(h.n)) body = body.slice(1);
      const next = heads[k + 1];
      if (next && body.length && body[body.length - 1] === String(next.n)) body = body.slice(0, -1);
      return { title: `Exercice ${h.n}${h.rest ? ' ' + h.rest : ''}`, statement: joinLines(body) };
    });
    let preamble = lines.slice(0, heads[0].i);
    if (preamble[preamble.length - 1] === String(heads[0].n)) preamble = preamble.slice(0, -1);
    return { preamble, exercises };
  }

  function guessClass(text, classes) {
    const t = fold(text);
    // La plus longue d'abord : « Première » avant un éventuel « 1ère ».
    const hit = [...classes].sort((a, b) => b.length - a.length).find((c) => new RegExp(`(^|[^a-z0-9])${fold(c).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(t));
    return hit || '';
  }

  function guessLang(text) {
    const t = fold(text);
    if (/javascript|\bjs\b|fonction flechee|console\.log/.test(t)) return 'javascript';
    if (/python|\bdef\b|print\(/.test(t)) return 'python';
    if (/\bphp\b/.test(t)) return 'php';
    if (/c\+\+|\bcpp\b|\bcout\b/.test(t)) return 'cpp';
    if (/langage c\b|\bprintf\b|\bscanf\b/.test(t)) return 'c';
    if (/algorithme|pseudo-?code/.test(t)) return 'pseudocode';
    return 'javascript';
  }

  // Python : #, tous les autres langages de l'application (y compris Algorithme) : //
  const commentPrefix = (lang) => (lang === 'python' ? '#' : '//');

  // notes : [{ line, text }] ; chaque remarque est insérée sous sa ligne, avec la même indentation.
  function annotate(code, lang, notes) {
    const c = commentPrefix(lang);
    const byLine = new Map();
    for (const n of notes || []) {
      if (!byLine.has(n.line)) byLine.set(n.line, []);
      byLine.get(n.line).push(n.text);
    }
    const out = [];
    code.split('\n').forEach((src, i) => {
      out.push(src);
      const indent = /^\s*/.exec(src)[0];
      for (const text of byLine.get(i + 1) || []) for (const part of String(text).split('\n')) out.push(`${indent}${c} ${part}`);
    });
    return out.join('\n');
  }

  // copy : { student, className, submittedAt, answers: [{ code }] }
  function copyText(assessment, copy) {
    const c = commentPrefix(assessment.lang);
    const rule = `${c} ${'='.repeat(60)}`;
    const lines = [rule, `${c} ${assessment.kind} : ${assessment.title}`, `${c} Élève : ${copy.student} (${copy.className})`,
      `${c} Remise le ${new Date(copy.submittedAt).toLocaleString('fr-FR')}`, rule];
    assessment.exercises.forEach((ex, i) => {
      const code = (copy.answers[i] && copy.answers[i].code) || '';
      lines.push('', `${c} ----- ${ex.title} -----`);
      for (const l of ex.statement.split('\n')) lines.push(`${c} ${l}`);
      lines.push('', code.trim() ? code.replace(/\s+$/, '') : `${c} (pas de réponse)`);
    });
    return lines.join('\n') + '\n';
  }

  const api = { splitExercises, guessClass, guessLang, commentPrefix, annotate, copyText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ExamParse = api;
})(typeof self !== 'undefined' ? self : globalThis);
