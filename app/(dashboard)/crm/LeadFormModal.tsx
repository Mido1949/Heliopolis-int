'use client';

import { useEffect, useRef, useState } from 'react';
import { Modal, Form, Input, Select, DatePicker, Upload, Row, Col, Button, Alert, message } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import type { UploadFile } from 'antd/es/upload/interface';
import { createClient } from '@/lib/supabase/client';
import { logLeadActivity } from '@/lib/supabase/activities';
import { LEAD_SOURCES, REGIONS, LEAD_CLIENT_TYPES, PIPELINE_STAGES } from '@/lib/constants';
import { normalizePhone } from '@/lib/phone';
import type { Lead } from '@/types';
import { useAuth } from '@/context/AuthContext';
import { useOrg } from '@/context/OrgContext';
import { uploadLeadFile } from '@/lib/lead-files';
import dayjs from 'dayjs';

const { TextArea } = Input;

interface LeadFormModalProps {
  open: boolean;
  lead: Lead | null;
  onClose: () => void;
  onSaved: () => void;
  defaultRegion?: string;
  /**
   * Market the new lead belongs to. Sent explicitly because the DB trigger
   * infers country from the creator's own profile — right for a rep, wrong
   * for an admin adding a Saudi lead from /crm-ksa.
   */
  defaultCountry?: 'EG' | 'SA';
}

type DupLead = { id: string; name: string | null; owner: string | null };

/**
 * The active lead that already holds this phone, if any. leads_active_phone_uniq
 * allows one per (country, phone), but RLS hides other reps' leads, so fall
 * back to an RPC that returns only the lead id and its owner's name.
 */
async function findDuplicate(
  supabase: ReturnType<typeof createClient>,
  normalized: string,
  country: string | null,
  excludeId: string | null,
): Promise<DupLead | null> {
  let query = supabase
    .from('leads')
    .select('id, name, assigned_user:profiles!leads_assigned_to_user_fkey(name)')
    .eq('phone_normalized', normalized)
    .is('archived_at', null)
    .limit(1);
  if (country) query = query.eq('country', country);
  if (excludeId) query = query.neq('id', excludeId);
  const { data } = await query.maybeSingle();
  if (data) {
    const owner = (data as { assigned_user?: { name?: string } | null }).assigned_user?.name ?? null;
    return { id: data.id as string, name: (data.name as string) || null, owner };
  }
  const { data: hidden } = await supabase.rpc('find_active_lead_by_phone', {
    p_phone_normalized: normalized,
    p_country: country,
    p_exclude: excludeId,
  });
  const row = Array.isArray(hidden) ? hidden[0] : null;
  return row ? { id: row.lead_id as string, name: null, owner: (row.owner_name as string) || null } : null;
}

function duplicateMessage(dup: DupLead | null) {
  if (!dup) return 'رقم الموبايل ده مسجل بالفعل لعميل تاني، ماينفعش يتكرر.';
  return dup.name
    ? `رقم الموبايل ده مسجل بالفعل للعميل «${dup.name}»${dup.owner ? ` (مع ${dup.owner})` : ''}، ماينفعش يتكرر.`
    : `رقم الموبايل ده مسجل بالفعل لعميل مع ${dup.owner || 'زميل تاني'}، ماينفعش يتكرر. كلّمه أو كلّم المدير يحوّلهولك.`;
}

export default function LeadFormModal({ open, lead, onClose, onSaved, defaultRegion, defaultCountry }: LeadFormModalProps) {
  const { user } = useAuth();
  const { currentOrgId, currentOrgSlug } = useOrg();
  const [form] = Form.useForm();
  const supabase = createClient();
  const isEdit = !!lead;
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  // name is null when RLS hides the lead (another rep's customer): we then
  // only know who owns it, from find_active_lead_by_phone.
  const [dupLead, setDupLead] = useState<DupLead | null>(null);
  const phoneValue = Form.useWatch('phone', form);

  useEffect(() => {
    if (!open) return;
    supabase.from('profiles').select('id, name').order('name')
      .then(({ data }) => setOwners((data || []) as { id: string; name: string }[]));
  }, [open, supabase]);

  // US6/FR-011: warn (don't block) when the entered phone matches an existing
  // lead on its normalized form. Debounced so it doesn't fire per keystroke.
  useEffect(() => {
    if (!open) { setDupLead(null); return; }
    const normalized = normalizePhone(phoneValue || '');
    if (!normalized) { setDupLead(null); return; }

    let cancelled = false;
    const timer = setTimeout(async () => {
      // Exclude the lead being edited from matching itself.
      const dup = await findDuplicate(supabase, normalized, lead?.country ?? defaultCountry ?? null, lead?.id ?? null);
      if (!cancelled) setDupLead(dup);
    }, 400);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [phoneValue, open, lead, supabase, defaultCountry]);

  useEffect(() => {
    if (!open) { setFileList([]); return; }
    if (lead) {
      form.setFieldsValue({
        ...lead,
        next_follow_up: lead.next_follow_up ? dayjs(lead.next_follow_up) : null,
      });
    } else {
      form.resetFields();
      if (defaultRegion) {
        form.setFieldsValue({ region: defaultRegion });
      }
    }
  }, [open, lead, form, defaultRegion]);

  // Attachments (usually a quote PDF) go on the lead's المقايسات tab. They
  // used to be sent only on create, without the lead id, and silently lost.
  const uploadAttachments = async (leadId: string) => {
    const files = fileList.map((f) => f.originFileObj as File | undefined).filter(Boolean) as File[];
    if (!files.length || !user || !currentOrgId || !currentOrgSlug) return;
    let failed = 0;
    let reason = '';
    for (const file of files) {
      try {
        await uploadLeadFile(file, { leadId, orgId: currentOrgId, orgSlug: currentOrgSlug, userId: user.id });
      } catch (err) {
        failed++;
        reason = err instanceof Error ? err.message : String(err);
      }
    }
    setFileList([]);
    if (failed < files.length) message.success('المقايسة اترفعت، والعميل اتنقل لمرحلة «تم عمل عرض السعر»', 5);
    // Show the real reason; app_errors logs the toast, so it reaches us too.
    if (failed) message.error(`${failed} ملف ماترفعش (${reason})`);
  };

  const handleSubmit = async () => {
    if (submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    try {
      const values = await form.validateFields();
      const payload = {
        ...values,
        deal_value: values.deal_value ? Number(values.deal_value) : null,
        next_follow_up: values.next_follow_up ? values.next_follow_up.toISOString() : null,
        pipeline_stage: values.pipeline_stage || 'NEW',
        // Keep the normalized match key in sync so manual leads dedupe too (US6).
        phone_normalized: values.phone ? normalizePhone(values.phone) : null,
        stage_timestamps: isEdit
          ? lead!.stage_timestamps
          : { [values.pipeline_stage || 'NEW']: new Date().toISOString() },
      };

      if (isEdit) {
        const { error } = await supabase
          .from('leads')
          .update(payload)
          .eq('id', lead!.id);
        if (error) throw error;

        // Non-blocking activity logs
        logLeadActivity(lead!.id, 'edit', {
          changes: Object.keys(values).filter(k => values[k] !== lead![k as keyof Lead])
        });

        await uploadAttachments(lead!.id);
        message.success('تم تحديث العميل بنجاح (Lead updated)');
      } else {
        const { data, error } = await supabase
          .from('leads')
          .insert({
            ...payload,
            org_id: currentOrgId,
            ...(defaultCountry ? { country: defaultCountry } : {}),
            assigned_to_user: values.assigned_to_user || user?.id,
            created_by: user?.id,
          })
          .select()
          .single();
        if (error) throw error;

        // Non-blocking activity log
        if (data) {
          logLeadActivity(data.id, 'creation');
          await uploadAttachments(data.id);
        }

        message.success('تم إضافة العميل بنجاح (Lead created)');
      }

      onSaved();
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'errorFields' in err) return;
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
      if (code === '23505') {
        // leads_active_phone_uniq: say whose customer it is instead of a generic error.
        const normalized = normalizePhone(form.getFieldValue('phone') || '');
        const dup = normalized
          ? await findDuplicate(supabase, normalized, lead?.country ?? defaultCountry ?? null, lead?.id ?? null)
          : null;
        setDupLead(dup);
        message.error(duplicateMessage(dup), 8);
      } else if (code === '42501') {
        message.error('مش مسموحلك تحفظ العميل ده بالشكل ده (غالباً بتسنده لحد تاني أو مش بتاعك). كلّم المدير.', 8);
      } else {
        const detail = err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : '';
        message.error(detail ? `حدث خطأ أثناء الحفظ (${detail})` : 'حدث خطأ أثناء الحفظ');
      }
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={isEdit ? 'تعديل عميل (Edit Lead)' : 'إضافة عميل جديد (New Lead)'}
      open={open}
      onCancel={onClose}
      onOk={handleSubmit}
      okText={isEdit ? 'تحديث (Update)' : 'إضافة (Add)'}
      cancelText="إلغاء (Cancel)"
      okButtonProps={{ style: { backgroundColor: '#D72B2B', borderColor: '#D72B2B' }, loading: submitting, disabled: submitting }}
      width={640}
      destroyOnClose
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{ source: 'Meta', pipeline_stage: 'NEW' }}
      >
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item
              name="name"
              label="الاسم (Name)"
              rules={[{ required: true, message: 'مطلوب' }]}
            >
              <Input placeholder="اسم العميل" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="company" label="الشركة (Company)">
              <Input placeholder="اسم الشركة" />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={24}>
            <Form.Item
              name="client_type"
              label="نوع العميل (Client Type)"
              rules={[{ required: true, message: 'نوع العميل مطلوب' }]}
            >
              <Select
                placeholder="اختر نوع العميل"
                options={LEAD_CLIENT_TYPES.map((t) => ({
                  value: t.value,
                  label: t.labelAr,
                }))}
              />
            </Form.Item>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="phone" label="الهاتف (Phone)">
              <Input placeholder="+201xxxxxxxxx" autoFocus onPressEnter={handleSubmit} />
            </Form.Item>
            {dupLead && (
              <Alert
                type="warning"
                showIcon
                className="mb-4 -mt-2"
                message={
                  dupLead.name ? (
                    <span>
                      ⚠️ يوجد عميل بنفس رقم الهاتف: <strong>{dupLead.name}</strong>
                      {dupLead.owner && <> (مع {dupLead.owner})</>}
                      {' '}
                      <a href={`/crm?lead=${dupLead.id}`} target="_blank" rel="noopener noreferrer">
                        عرض العميل
                      </a>
                    </span>
                  ) : (
                    <span>⚠️ {duplicateMessage(dupLead)}</span>
                  )
                }
              />
            )}
          </Col>
          <Col span={12}>
            <Form.Item
              name="email"
              label="البريد (Email)"
              rules={[{ type: 'email', message: 'بريد غير صالح' }]}
            >
              <Input placeholder="email@example.com" />
            </Form.Item>
          </Col>
        </Row>

        {/* ② Classification */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="source" label="المصدر (Source)">
              <Select
                options={LEAD_SOURCES.map((s) => ({
                  value: s.value,
                  label: s.labelAr,
                }))}
              />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="region" label="المنطقة (Region)">
              <Select
                allowClear
                placeholder="اختر"
                options={REGIONS.map((r) => ({
                  value: r.value,
                  label: r.labelAr,
                }))}
              />
            </Form.Item>
          </Col>
        </Row>

        {/* ③ Project */}
        <Form.Item name="project_description" label="وصف المشروع (Project)">
          <TextArea rows={2} placeholder="ما أرسله العميل عن مشروعه..." />
        </Form.Item>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="project_capacity" label="السعة المطلوبة (Capacity)">
              <Input placeholder="مثال: 10 طن / 8 HP" />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="deal_value" label="القيمة المتوقعة (Expected Value)">
              <Input type="number" placeholder="EGP" />
            </Form.Item>
          </Col>
        </Row>

        {/* ④ Pipeline & ownership */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Item name="pipeline_stage" label="المرحلة (Stage)">
              <Select
                options={PIPELINE_STAGES.map((s) => ({
                  value: s.value,
                  label: `${s.emoji} ${s.labelAr}`,
                }))}
              />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="assigned_to_user" label="المسؤول (Owner)">
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="اختر المسؤول"
                options={owners.map((o) => ({ value: o.id, label: o.name }))}
              />
            </Form.Item>
          </Col>
        </Row>

        {/* ⑤ Attachments */}
        <Form.Item label="المرفقات (Attachments)">
          <Upload
            multiple
            beforeUpload={() => false}
            fileList={fileList}
            onChange={({ fileList: fl }) => setFileList(fl)}
          >
            <Button icon={<UploadOutlined />}>اختر ملفات</Button>
          </Upload>
        </Form.Item>

        {/* ⑥ Follow-up & Notes */}
        <Form.Item name="next_follow_up" label="المتابعة القادمة (Next Follow-up)">
          <DatePicker
            className="w-full"
            placeholder="اختر التاريخ"
            // a past date puts the lead straight back in today's follow-ups
            disabledDate={(d) => d.isBefore(dayjs(), 'day')}
          />
        </Form.Item>

        <Form.Item name="notes" label="ملاحظات (Notes)">
          <TextArea rows={3} placeholder="ملاحظات إضافية..." />
        </Form.Item>
      </Form>
    </Modal>
  );
}
