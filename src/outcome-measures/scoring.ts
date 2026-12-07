import type { Prisma } from '@prisma/client';

export const instrumentKeys = ['VAS_NRS', 'ODI', 'NDI', 'LEFS', 'DASH'] as const;
export type InstrumentKey = typeof instrumentKeys[number];
export type ScoreResult = { score: number; maximumScore: number; scoreUnit: string; scoreDetails: Prisma.InputJsonObject };

export function scoreAnswers(instrument: InstrumentKey, answers: Array<number | null>): ScoreResult {
  const config = {
    ODI: { max: 5 }, NDI: { max: 5 }, LEFS: { max: 4 }, DASH: { max: 5 },
  } as const;
  let completed = 0, rawScore = 0, maximumScore = 0, score: number, unit: string;
  const details: Record<string, Prisma.InputJsonValue | string | number | null> = {
    format: 'onephysio-outcome-measure-v1', instrument, answers: answers as Prisma.InputJsonValue,
  };
  if (instrument === 'VAS_NRS') {
    score = answers[0]!; maximumScore = 10; rawScore = score; completed = 1; unit = 'points';
    details.interpretation = 'Pain intensity: lower scores indicate less pain.';
    details.rawMaximumScore = 10;
  } else {
    const measure = config[instrument];
    completed = answers.filter((answer) => answer !== null).length;
    rawScore = answers.reduce<number>((total, answer) => total + (answer ?? 0), 0);
    if (instrument === 'DASH') {
      maximumScore = 100; unit = '% disability';
      score = ((rawScore / completed) - 1) * 25;
      details.interpretation = 'Higher scores indicate greater upper-limb disability.';
    } else if (instrument === 'LEFS') {
      maximumScore = 80; unit = 'points'; score = rawScore;
      details.percentOfMaximum = Math.round((score / 80) * 10000) / 100;
      details.interpretation = 'Higher scores indicate better lower-limb function.';
    } else {
      maximumScore = 100; unit = '% disability';
      score = (rawScore / (completed * measure.max)) * 100;
      details.interpretation = instrument === 'ODI' ? 'Higher scores indicate greater low-back-related disability.' : 'Higher scores indicate greater neck-related disability.';
    }
    details.rawMaximumScore = completed * measure.max;
  }
  details.rawScore = rawScore;
  details.completedItems = completed;
  details.totalItems = answers.length;
  details.direction = instrument === 'LEFS' ? 'higher-is-better' : 'lower-is-better';
  return { score: Math.round(score * 1000) / 1000, maximumScore, scoreUnit: unit!, scoreDetails: details as Prisma.InputJsonObject };
}
