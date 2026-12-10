'use client';

import { useState, useCallback, useEffect, useMemo } from 'react';
import { DragDropContext, Droppable, Draggable, DropResult } from '@hello-pangea/dnd';
import { message, Modal, Input } from 'antd';
import { PIPELINE_STAGES, PIPELINE_ZONES, LEAD_SOURCES, slaColor, stageAgeDays } from '@/lib/constants';
import type { Lead, PipelineStage } from '@/types';
import { createClient } from '@/lib/supabase/client';
import { withTimeout } from '@/lib/utils';
import { useAuth } from '@/context/AuthContext';
import { useOrg } from '@/context/OrgContext';
import WhatsAppTemplateButton from './WhatsAppTemplateButton';
import { crmScopeClass } from './ui';
import StageDetailsModal, { type StageDetails } from './StageDetailsModal';
import { detailForStage } from '@/lib/leads/stageRules';
import { statusForStage } from '@/lib/leads/stageStatus';

const sourceLabel = (v?: string) => LEAD_SOURCES.find((s) => s.value === v)?.labelAr || v || '';

const STAGE_PAGE_SIZE = 50;

/** Extra filters from the CRM page's chips and selects. */
export interface BoardFilters {
  source?: string;
  region?: string;
  /** profile id, or 'none' for unassigned */
  owner?: string;
  /** only the NEW column */
  onlyNew?: boolean;
  /** restrict to these lead ids (null = no restriction) */
  leadIds?: string[] | null;
}

interface KanbanViewProps {
  filters?: BoardFilters;
  search?: string;
  // crm-ksa scopes its board to Saudi regions and, for non-admin/manager reps,
  // to their own leads only — mirrors that page's own fetchLeads filters.
  /** Market to show. Omit to show whatever RLS allows the viewer. */
  country?: 'EG' | 'SA';
  restrictToUserId?: string;
  onLeadClick: (lead: Lead) => void;
}

// SLA color → readable text color for the stage-age indicator on the card.
const SLA_TEXT_COLOR: Record<'green' | 'amber' | 'red', string> = {
  green: '#1F9D55',
  amber: '#E8900C',
  red: '#E0342B',
};

export default function KanbanView({ search, country, restrictToUserId, filters, onLeadClick }: KanbanViewProps) {
  const filtersKey = JSON.stringify(filters ?? {});
  const { user, isStaff } = useAuth();
  const { currentOrgId } = useOrg();
  const supabase = createClient();
  const [pendingWon, setPendingWon] = useState<{ leadId: string; fromStage: string } | null>(null);
  // A drop on LOST / QUOTED waits here until its reason or value is filled in.
  const [pendingMove, setPendingMove] = useState<{ leadId: string; fromStage: string; newStage: PipelineStage } | null>(null);
  const [dealValue, setDealValue] = useState<number | null>(null);
  const [dealName, setDealName] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);

  // Each stage column loads (and paginates) its own leads instead of the
  // board grouping one globally-paginated list client-side — otherwise a
  // small page size means most stages render empty even when they hold
  // hundreds of leads (the query's global order puts them all in one place).
  const [stageLeads, setStageLeads] = useState<Record<string, Lead[]>>({});
  const [stageCounts, setStageCounts] = useState<Record<string, number>>({});
  const [stagePages, setStagePages] = useState<Record<string, number>>({});
  const [loadingStages, setLoadingStages] = useState<Record<string, boolean>>({});

  // Manual-philosophy guard (T014): a non-owner, non-leader/manager may only
  // claim a lead — never silently change its stage/owner via drag or the
  // drawer. Owner + leaders (admin/Manager/CS|Tech Team Leader) act normally.
  const canActOn = (lead: Lead) => isStaff || lead.assigned_to_user === user?.id;

  const leads = useMemo(() => Object.values(stageLeads).flat(), [stageLeads]);

  const buildStageQuery = useCallback((stage: string) => {
    let q = supabase
      .from('leads')
      .select('*, assigned_user:profiles!leads_assigned_to_user_fkey(id, name)', { count: 'exact' })
      .eq('pipeline_stage', stage);
    // Archived leads (closed LOST, cleaned 2026-11-01) leave the board but a
    // search still finds them, so nobody loses a customer who comes back.
    if (!search) q = q.is('archived_at', null);
    if (search) {
      const safe = search.replace(/[,()\*]/g, ' ').trim();
      if (safe) q = q.or(`name.ilike.%${safe}%,company.ilike.%${safe}%,phone.ilike.%${safe}%`);
    }
    if (country) q = q.eq('country', country);
    if (restrictToUserId) q = q.eq('assigned_to_user', restrictToUserId);
    if (filters?.source) q = q.eq('source', filters.source);
    if (filters?.region) q = q.eq('region', filters.region);
    if (filters?.owner === 'none') q = q.is('assigned_to_user', null);
    else if (filters?.owner) q = q.eq('assigned_to_user', filters.owner);
    if (filters?.leadIds) q = q.in('id', filters.leadIds.length ? filters.leadIds : ['00000000-0000-0000-0000-000000000000']);
    return q.order('updated_at', { ascending: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, search, country, restrictToUserId, filtersKey]);

  const loadStagePage = useCallback(async (stage: string, page: number) => {
    setLoadingStages((p) => ({ ...p, [stage]: true }));
    try {
      const from = (page - 1) * STAGE_PAGE_SIZE;
      const to = page * STAGE_PAGE_SIZE - 1;
      const { data, count } = await withTimeout(
        buildStageQuery(stage).range(from, to),
        15000,
        'Stage leads'
      );
      setStageLeads((prev) => ({
        ...prev,
        [stage]: page === 1 ? ((data || []) as Lead[]) : [...(prev[stage] || []), ...((data || []) as Lead[])],
      }));
      setStageCounts((prev) => ({ ...prev, [stage]: count ?? 0 }));
      setStagePages((prev) => ({ ...prev, [stage]: page }));
    } catch {
      message.error('فشل تحميل بيانات المرحلة');
    } finally {
      setLoadingStages((p) => ({ ...p, [stage]: false }));
    }
  }, [buildStageQuery]);

  const refreshStages = useCallback((stages: string[]) => {
    Array.from(new Set(stages)).forEach((s) => loadStagePage(s, 1));
  }, [loadStagePage]);

  // Fire all ten stage loads independently (not Promise.all) so each column
  // populates as its own request finishes instead of the whole board waiting
  // on the slowest one.
  useEffect(() => {
    PIPELINE_STAGES.forEach((s) => loadStagePage(s.value, 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, currentOrgId, country, restrictToUserId, filtersKey]);

  const claim = async (lead: Lead) => {
    if (claimingId) return;
    setClaimingId(lead.id);
    try {
      const res = await fetch(`/api/leads/${lead.id}/claim`, { method: 'POST' });
      if (res.status === 409) {
        message.warning('تم استلام هذا العميل بالفعل');
        refreshStages([lead.pipeline_stage || 'NEW']);
        return;
      }
      if (!res.ok) {
        message.error('فشل الاستلام');
        return;
      }
      message.success('تم الاستلام');
      refreshStages([lead.pipeline_stage || 'NEW']);
    } catch {
      message.error('فشل الاستلام');
    } finally {
      setClaimingId(null);
    }
  };

  const onDragEnd = async (result: DropResult) => {
    const { destination, source, draggableId } = result;

    if (!destination) return;
    if (destination.droppableId === source.droppableId && destination.index === source.index) return;

    const newStage = destination.droppableId as PipelineStage;
    const leadId = draggableId;
    const lead = leads.find(l => l.id === leadId);

    if (lead && !canActOn(lead)) {
      message.warning(
        lead.assigned_to_user ? 'هذا العميل مُستلم من شخص آخر' : 'يجب استلام العميل أولاً قبل نقل مرحلته'
      );
      return;
    }

    if (newStage === 'WON') {
      setDealName(lead?.name || '');
      setPendingWon({ leadId, fromStage: source.droppableId });
      setDealValue(null);
      return;
    }

    if (detailForStage(newStage)) {
      setPendingMove({ leadId, fromStage: source.droppableId, newStage });
      return;
    }
    await applyMove(leadId, source.droppableId, newStage);
  };

  const applyMove = async (leadId: string, fromStage: string, newStage: PipelineStage, details?: StageDetails) => {
    const now = new Date().toISOString();
    const moved = leads.find((l) => l.id === leadId);
    const stage_timestamps = { ...(moved?.stage_timestamps || {}), [newStage]: now };

    const { error } = await supabase.from('leads')
      .update({ pipeline_stage: newStage, status: statusForStage(newStage), stage_timestamps, updated_at: now, ...details })
      .eq('id', leadId);
    if (error) { message.error('فشل تحديث المرحلة'); return; }
    setPendingMove(null);

    supabase.from('lead_activities').insert({
      lead_id: leadId,
      user_id: user?.id,
      type: 'status_change',
      body: `${moved?.pipeline_stage || 'NEW'} → ${newStage}`,
      org_id: moved?.org_id ?? currentOrgId,
    });
    refreshStages([fromStage, newStage]);
  };

  const confirmWon = async () => {
    if (!pendingWon || dealValue === null || dealValue <= 0) {
      message.error('يرجى إدخال قيمة الصفقة');
      return;
    }
    setSubmitting(true);
    const now = new Date().toISOString();
    const moved = leads.find((l) => l.id === pendingWon.leadId);
    const stage_timestamps = { ...(moved?.stage_timestamps || {}), WON: now };

    const { error } = await supabase.from('leads')
      .update({ pipeline_stage: 'WON', status: statusForStage('WON'), stage_timestamps, updated_at: now, deal_value: dealValue })
      .eq('id', pendingWon.leadId);
    if (error) {
      message.error('فشل تحديث المرحلة');
      setSubmitting(false);
      return;
    }

    supabase.from('lead_activities').insert({
      lead_id: pendingWon.leadId,
      user_id: user?.id,
      type: 'status_change',
      body: `${moved?.pipeline_stage || 'NEW'} → WON`,
      org_id: moved?.org_id ?? currentOrgId,
    });

    const fromStage = pendingWon.fromStage;
    setSubmitting(false);
    setPendingWon(null);
    refreshStages([fromStage, 'WON']);
  };

  const columns = PIPELINE_STAGES.filter((s) => !filters?.onlyNew || s.value === 'NEW').map((s) => {
    const items = stageLeads[s.value] || [];
    const total = stageCounts[s.value] ?? items.length;
    return {
      key: s.value,
      label: s.labelAr,
      color: s.color,
      items,
      total,
      hasMore: items.length < total,
      loading: !!loadingStages[s.value],
    };
  });

  // Same board as the Heliopolis Real Estate CRM: one horizontal row of soft
  // columns, white cards. Zones (tech / CS / sales) show as the column's
  // small caption so the team split is still visible.
  const zoneOf = (stage: string) => {
    const z = PIPELINE_STAGES.find((s) => s.value === stage)?.zone;
    return PIPELINE_ZONES.find((x) => x.value === z);
  };

  return (
    <>
      <DragDropContext onDragEnd={onDragEnd}>
        <div className={`${crmScopeClass} flex gap-3 overflow-x-auto pb-4 snap-x`}>
          {columns.map((col) => {
            const zone = zoneOf(col.key);
            return (
              <Droppable droppableId={col.key} key={col.key}>
                {(provided, snapshot) => (
                  <div
                    ref={provided.innerRef}
                    {...provided.droppableProps}
                    className="w-[272px] shrink-0 snap-start rounded-[18px] p-2 transition-colors flex flex-col"
                    style={{ background: snapshot.isDraggingOver ? 'rgba(0,0,0,.06)' : 'rgba(0,0,0,.03)' }}
                  >
                    <div className="flex items-center justify-between px-2 py-1.5 mb-1">
                      <span className="flex items-center gap-2 text-[14px] font-semibold">
                        <span className="crm-dot" style={{ background: col.color }} />{col.label}
                      </span>
                      <span className="text-[12.5px] crm-sub">{col.loading && col.items.length === 0 ? '…' : col.total}</span>
                    </div>
                    {zone && <div className="px-2 -mt-1 mb-1.5 text-[11.5px] crm-faint">{zone.labelAr}</div>}
                    <div className="space-y-2 min-h-[60px] flex-grow">
                      {col.loading && col.items.length === 0 && (
                        <div className="text-center py-6 crm-faint text-[12.5px]">بيحمّل…</div>
                      )}
                      {col.items.map((lead, index) => {
                        const sla = lead.stage_timestamps?.[lead.pipeline_stage || 'NEW'] ? slaColor(lead) : null;
                        const sub = [lead.company, sourceLabel(lead.source), lead.region].filter(Boolean).join(' · ');
                        return (
                          <Draggable key={lead.id} draggableId={lead.id} index={index}>
                            {(prov, snap) => (
                              <div
                                ref={prov.innerRef}
                                {...prov.draggableProps}
                                {...prov.dragHandleProps}
                                onClick={() => onLeadClick(lead)}
                                style={{ ...prov.draggableProps.style, userSelect: 'none' }}
                                className={`crm-card p-3 cursor-pointer ${snap.isDragging ? 'shadow-xl rotate-[1deg]' : ''}`}
                              >
                                <div className="font-medium text-[14.5px] truncate">{lead.name}</div>
                                {sub && <div className="text-[12.5px] crm-sub mt-0.5 truncate">{sub}</div>}
                                {lead.deal_value != null && col.key === 'WON' && (
                                  <div className="text-[12.5px] font-semibold mt-0.5" style={{ color: 'var(--crm-green)' }}>
                                    ${lead.deal_value.toLocaleString()}
                                  </div>
                                )}
                                <div className="flex items-center justify-between gap-2 mt-2 text-[12px] crm-faint">
                                  {lead.assigned_user?.name ? (
                                    <span className="truncate">{lead.assigned_user.name}</span>
                                  ) : (
                                    <button
                                      type="button"
                                      className="crm-chip !h-6 !px-2.5"
                                      disabled={claimingId === lead.id}
                                      onClick={(e) => { e.stopPropagation(); claim(lead); }}
                                    >
                                      {claimingId === lead.id ? '…' : 'استلام'}
                                    </button>
                                  )}
                                  <span className="flex items-center gap-1.5 shrink-0">
                                    {lead.stage_timestamps?.[lead.pipeline_stage || 'NEW'] && (
                                      <span className="flex items-center gap-1" style={{ color: sla ? SLA_TEXT_COLOR[sla] : undefined }}
                                        title="أيام في المرحلة دي">
                                        {sla && <span className="crm-dot !w-1.5 !h-1.5" style={{ background: SLA_TEXT_COLOR[sla] }} />}
                                        {stageAgeDays(lead)} يوم
                                      </span>
                                    )}
                                    {lead.phone && (
                                      <span onClick={(e) => e.stopPropagation()}>
                                        <WhatsAppTemplateButton lead={lead} variant="icon" />
                                      </span>
                                    )}
                                  </span>
                                </div>
                              </div>
                            )}
                          </Draggable>
                        );
                      })}
                      {provided.placeholder}
                    </div>
                    {col.hasMore && (
                      <button
                        type="button"
                        className="crm-btn crm-btn-soft crm-btn-sm w-full mt-2"
                        disabled={col.loading}
                        onClick={() => loadStagePage(col.key, (stagePages[col.key] || 1) + 1)}
                      >
                        {col.loading ? 'بيحمّل…' : `عرض المزيد (${col.total - col.items.length})`}
                      </button>
                    )}
                  </div>
                )}
              </Droppable>
            );
          })}
        </div>
      </DragDropContext>

      <StageDetailsModal
        stage={pendingMove?.newStage ?? null}
        leadName={leads.find((l) => l.id === pendingMove?.leadId)?.name}
        onCancel={() => setPendingMove(null)}
        onConfirm={(d) => (pendingMove ? applyMove(pendingMove.leadId, pendingMove.fromStage, pendingMove.newStage, d) : undefined)}
      />
      <Modal
        title="تم الفوز — أدخل قيمة الصفقة (Won — enter deal value)"
        open={!!pendingWon}
        onCancel={() => setPendingWon(null)}
        onOk={confirmWon}
        okText="تأكيد (Confirm)"
        cancelText="إلغاء"
        confirmLoading={submitting}
        okButtonProps={{ disabled: dealValue === null || dealValue <= 0 }}
      >
        <p className="mb-3">العميل: <strong>{dealName}</strong></p>
        <p className="text-sm text-gray-500 mb-3">قيمة الصفقة مطلوبة عند نقل العميل إلى مرحلة &ldquo;تم الفوز&rdquo;.</p>
        <Input
          type="number"
          min={1}
          placeholder="قيمة الصفقة (USD)"
          value={dealValue ?? ''}
          onChange={(e) => setDealValue(e.target.value ? Number(e.target.value) : null)}
          prefix="$"
        />
      </Modal>
    </>
  );
}
