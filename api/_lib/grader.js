'use strict';
// Correction automatique d'une copie par Claude : chaque exercice est noté sur 10, ligne par ligne,
// avec bienveillance (on récompense le raisonnement, pas seulement le résultat exact).
// La note finale (sur 10, 15, 20…) est calculée ensuite par finalScore, selon le barème de l'épreuve.
// Sans ANTHROPIC_API_KEY, la copie reste « à corriger » : l'enseignant relance la correction ou note à la main.

const Anthropic = require('@anthropic-ai/sdk');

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

function createGrader(env = process.env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const model = env.ANTHROPIC_MODEL || 'claude-opus-5-5';

  return async function grade(assessment, answers) {
    // Copie entièrement vide : pas besoin de l'IA.
    if (!answers.some((a) => a.code.trim())) {
      return { status: 'done', gradedAt: new Date().toISOString(), comment: 'Copie vide.', exercises: normalize({}, assessment, answers) };
    }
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
