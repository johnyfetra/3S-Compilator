'use strict';
// Correction automatique d'une copie : chaque exercice est noté sur 10, ligne par ligne,
// avec bienveillance (on récompense le raisonnement, pas seulement le résultat exact).
// La note finale (sur 10, 15, 20…) est calculée ensuite par finalScore, selon le barème de l'épreuve.
//   - ANTHROPIC_API_KEY : Claude (en ligne, le plus fiable) ;
//   - sinon OLLAMA_MODEL : petite IA locale (Ollama, sans connexion ; version bureau par défaut) ;
//   - sinon pas de correction automatique : la copie reste « à corriger » et l'enseignant note à la main.

const http = require('node:http');
const https = require('node:https');

const VERDICTS = ['correct', 'acceptable', 'incorrect'];
const WORKS = ['oui', 'partiellement', 'non'];

const SCHEMA = {
  type: 'object',
  properties: {
    exercises: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          score: { type: 'number', description: 'Note de l\'exercice sur 10' },
          works: { type: 'string', enum: WORKS },
          comment: { type: 'string' },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                line: { type: 'integer' },
                verdict: { type: 'string', enum: VERDICTS },
                comment: { type: 'string' },
              },
              required: ['line', 'verdict', 'comment'],
              additionalProperties: false,
            },
          },
        },
        required: ['score', 'works', 'comment', 'lines'],
        additionalProperties: false,
      },
    },
    comment: { type: 'string' },
  },
  required: ['exercises', 'comment'],
  additionalProperties: false,
};

const SYSTEM = `Tu es un professeur d'informatique bienveillant d'un lycée à Madagascar. Tu corriges la copie d'un élève : pour chaque exercice, l'énoncé, le programme de l'élève (lignes numérotées) et ce que le programme a affiché la dernière fois que l'élève l'a exécuté.

Pour chaque exercice :
- Lis le programme ligne par ligne. Pour chaque ligne non vide, donne un verdict : « correct » (juste), « acceptable » (raisonnement valable malgré une maladresse, une syntaxe approximative ou un oubli mineur), « incorrect » (faux ou sans rapport avec l'énoncé). Commentaire court, en français simple, adressé à l'élève (tutoiement).
- Indique si le programme fonctionne : « oui », « partiellement » ou « non ». Appuie-toi sur le code et sur la sortie fournie ; si la sortie manque, raisonne sur le code.
- Note sur 10. Ne sois pas trop strict : ce qui compte, c'est que chaque ligne ait une logique et que le raisonnement réponde à l'énoncé. Un programme qui fonctionne et répond à l'énoncé mérite au moins 8, même s'il n'est pas élégant. Une démarche juste avec quelques erreurs mérite la moitié des points ou plus. Un programme vide ou hors sujet vaut 0.
- Un commentaire de 1 à 3 phrases : ce qui est réussi, puis ce qu'il faut corriger.

Termine par un commentaire général de 1 à 3 phrases sur l'ensemble de la copie. Donne exactement un résultat par exercice, dans l'ordre.`;

const numbered = (code) => code.split('\n').map((l, i) => `${String(i + 1).padStart(3)} | ${l}`).join('\n');

function prompt(assessment, answers) {
  return assessment.exercises.map((ex, i) => {
    const a = answers[i] || { code: '', output: '' };
    return [
      `=== Exercice ${i + 1} : ${ex.title} ===`,
      `Énoncé :\n${ex.statement}`,
      `Programme de l'élève (${assessment.lang}) :\n${a.code.trim() ? numbered(a.code) : '(vide)'}`,
      `Dernière sortie affichée :\n${a.output && a.output.trim() ? a.output.slice(0, 4000) : '(non exécuté)'}`,
    ].join('\n\n');
  }).join('\n\n');
}

const clamp = (n) => Math.min(10, Math.max(0, Math.round(Number(n) * 2) / 2 || 0));

// Remet le résultat en forme : un exercice par énoncé, notes entre 0 et 10, lignes existantes uniquement.
function normalize(result, assessment, answers) {
  return assessment.exercises.map((_, i) => {
    const code = (answers[i] && answers[i].code) || '';
    const r = (result.exercises || [])[i];
    if (!code.trim()) return { score: 0, works: 'non', comment: 'Exercice non traité.', lines: [] };
    if (!r) return { score: 0, works: 'non', comment: 'Exercice non évalué.', lines: [] };
    const count = code.split('\n').length;
    return {
      score: clamp(r.score),
      works: WORKS.includes(r.works) ? r.works : 'non',
      comment: String(r.comment || ''),
      lines: (r.lines || []).filter((l) => Number.isInteger(l.line) && l.line >= 1 && l.line <= count && VERDICTS.includes(l.verdict))
        .map((l) => ({ line: l.line, verdict: l.verdict, comment: String(l.comment || '') })),
    };
  });
}

const emptyCopy = (assessment, answers) => ({ status: 'done', gradedAt: new Date().toISOString(), comment: 'Copie vide.', exercises: normalize({}, assessment, answers) });

function claudeGrader(env) {
  const Anthropic = require('@anthropic-ai/sdk'); // chargé seulement si utilisé (absent du besoin de la version bureau)
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.ANTHROPIC_MODEL || 'claude-opus-5-5';

  return async function grade(assessment, answers) {
    if (!answers.some((a) => a.code.trim())) return emptyCopy(assessment, answers);
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: prompt(assessment, answers) }],
    });
    if (response.stop_reason === 'refusal') throw new Error('La correction automatique a été refusée pour cette copie.');
    if (response.stop_reason === 'max_tokens') throw new Error('Correction trop longue, interrompue.');
    const text = response.content.find((b) => b.type === 'text');
    const result = JSON.parse(text ? text.text : '{}');
    return {
      status: 'done',
      model: response.model,
      gradedAt: new Date().toISOString(),
      comment: String(result.comment || ''),
      exercises: normalize(result, assessment, answers),
    };
  };
}

// Requête JSON avec node:http (la version bureau tourne sur Node 16, sans fetch).
function postJson(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(body));
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 400) return reject(new Error(`IA locale : erreur ${res.statusCode} ${text.slice(0, 200)}`));
        try { resolve(JSON.parse(text)); } catch (e) { reject(new Error('IA locale : réponse illisible.')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('IA locale : pas de réponse (délai dépassé).')));
    req.on('error', (e) => reject(e.code === 'ECONNREFUSED'
      ? new Error('IA locale introuvable : installez Ollama (ollama.com) puis lancez « ollama pull ' + body.model + ' ».')
      : e));
    req.end(data);
  });
}

// Petite IA locale via Ollama (https://ollama.com) : la sortie est contrainte au même schéma JSON.
function ollamaGrader(env) {
  const base = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const model = env.OLLAMA_MODEL;
  return async function grade(assessment, answers) {
    if (!answers.some((a) => a.code.trim())) return emptyCopy(assessment, answers);
    const r = await postJson(`${base}/api/chat`, {
      model,
      stream: false,
      format: SCHEMA,
      options: { temperature: 0 },
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt(assessment, answers) }],
    }, 10 * 60 * 1000); // petit PC sans carte graphique : la correction peut prendre plusieurs minutes
    const result = JSON.parse((r.message && r.message.content) || '{}');
    return {
      status: 'done',
      model: `${model} (local)`,
      gradedAt: new Date().toISOString(),
      comment: String(result.comment || ''),
      exercises: normalize(result, assessment, answers),
    };
  };
}

function createGrader(env = process.env) {
  if (env.ANTHROPIC_API_KEY) return claudeGrader(env);
  if (env.OLLAMA_MODEL) return ollamaGrader(env);
  return null;
}

// Note finale sur le barème de l'épreuve (10, 15, 20…) : moyenne des exercices, chacun sur 10,
// la note de l'enseignant remplaçant celle de l'IA quand il en a mis une. null si rien n'est noté.
function finalScore(attempt, scale) {
  const ai = attempt.grade && attempt.grade.status === 'done' ? attempt.grade.exercises : null;
  const manual = (attempt.override && attempt.override.scores) || [];
  const n = Math.max(ai ? ai.length : 0, attempt.answers.length);
  if (!n) return null;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const s = typeof manual[i] === 'number' ? manual[i] : ai && ai[i] ? ai[i].score : null;
    if (s === null) return null; // exercice sans note : pas de note finale
    total += s;
  }
  return Math.round((total / (n * 10)) * scale * 4) / 4; // au quart de point
}

module.exports = { createGrader, finalScore, normalize };
