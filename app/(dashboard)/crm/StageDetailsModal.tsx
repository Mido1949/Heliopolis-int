'use client';

// Asks for what a stage move must carry before it is saved (lib/leads/stageRules):
// a loss reason for LOST, the quote value for QUOTED, the deal value for WON.
import { useEffect, useState } from 'react';
import { Modal, Select, InputNumber, message } from 'antd';
import { LOST_REASONS } from '@/lib/constants';
import { detailForStage, stageMoveError } from '@/lib/leads/stageRules';

export interface StageDetails { lost_reason?: string; deal_value?: number }

export default function StageDetailsModal({
  stage, leadName, initial, onCancel, onConfirm,
}: {
  /** The stage being moved to; null keeps the modal closed. */
  stage: string | null;
  leadName?: string | null;
  initial?: { lost_reason?: string | null; deal_value?: number | null };
  onCancel: () => void;
  onConfirm: (details: StageDetails) => unknown;
}) {
  const need = stage ? detailForStage(stage) : null;
  const [reason, setReason] = useState<string | undefined>();
  const [value, setValue] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!stage) return;
    setReason(initial?.lost_reason ?? undefined);
    setValue(initial?.deal_value ?? null);
  }, [stage, initial?.lost_reason, initial?.deal_value]);

  const title = need === 'lost_reason' ? 'سبب الخسارة'
    : stage === 'WON' ? 'قيمة الصفقة' : 'قيمة عرض السعر';

  const ok = async () => {
    if (!stage) return;
    const details: StageDetails = need === 'lost_reason'
      ? { lost_reason: reason }
      : { deal_value: value ?? undefined };
    const err = stageMoveError(stage, details);
    if (err) { message.error(err); return; }
    setSaving(true);
    try { await onConfirm(details); } finally { setSaving(false); }
  };

  return (
    <Modal
      open={!!stage && !!need}
      title={leadName ? `${title} — ${leadName}` : title}
      okText="حفظ"
      cancelText="إلغاء"
      confirmLoading={saving}
      onOk={ok}
      onCancel={onCancel}
      destroyOnClose
    >
      {need === 'lost_reason' ? (
        <Select
          style={{ width: '100%' }}
          placeholder="اختار السبب"
          value={reason}
          onChange={setReason}
          options={LOST_REASONS.map((r) => ({ value: r.value, label: r.labelAr }))}
        />
      ) : (
        <InputNumber
          style={{ width: '100%' }}
          min={1}
          placeholder="القيمة بالجنيه"
          value={value}
          onChange={(v) => setValue(typeof v === 'number' ? v : null)}
          formatter={(v) => `${v}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
          parser={(v) => Number((v || '').replace(/,/g, ''))}
          addonAfter="ج.م"
        />
      )}
    </Modal>
  );
}
