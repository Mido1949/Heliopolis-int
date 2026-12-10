// What a stage move must carry (Mido 2026-12-10):
//   LOST   → a loss reason, so reports and Meta learn why.
//   QUOTED → the quote value, so the value of open quotes is known.
//   WON    → the deal value (already required on the board).
// Pure helpers only (no imports), so `node --test` can run the tests directly.

export type StageDetail = 'lost_reason' | 'deal_value';

/** The detail a move to `stage` needs, or null when the move needs nothing. */
export function detailForStage(stage: string): StageDetail | null {
  if (stage === 'LOST') return 'lost_reason';
  if (stage === 'QUOTED' || stage === 'WON') return 'deal_value';
  return null;
}

/** Arabic error when the move is missing its detail, else null. */
export function stageMoveError(
  stage: string,
  values: { lost_reason?: string | null; deal_value?: number | null },
): string | null {
  const need = detailForStage(stage);
  if (need === 'lost_reason' && !(values.lost_reason && values.lost_reason.trim())) {
    return 'اختار سبب الخسارة الأول';
  }
  if (need === 'deal_value') {
    const v = values.deal_value;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      return stage === 'WON' ? 'اكتب قيمة الصفقة الأول' : 'اكتب قيمة عرض السعر الأول';
    }
  }
  return null;
}
