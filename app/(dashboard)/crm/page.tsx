'use client';

// HelioMax CRM — same look and flow as the Heliopolis Real Estate CRM
// (D:\heliopolis-crm components/LeadsView.tsx): big title, list/board switch,
// one search box, quick chips, stage chips, simple selects. Data rules are
// HelioMax's own: Egyptian book only (country = 'EG'), RLS decides who sees
// what, archived leads only come back through search.
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { Dropdown, message, Popconfirm } from 'antd';
import type { MenuProps } from 'antd';
import Link from 'next/link';
import {
  Plus, Search, Users, Upload, AlarmClock, MoreHorizontal, MessageCircle, Phone, ChevronRight, ChevronLeft, CheckSquare,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { LEAD_SOURCES, PIPELINE_STAGES, REGIONS, LOST_REASONS } from '@/lib/constants';
import { getWhatsAppUrl } from '@/lib/utils';
import type { Lead } from '@/types';
import LeadDrawer from './LeadDrawer';
import LeadFormModal from './LeadFormModal';
import KanbanView, { type BoardFilters } from './KanbanView';
import ImportModal from './ImportModal';
import MyDayList from '../my-leads/MyDayList';
import { useAuth } from '@/context/AuthContext';
import { Avatar, CrmScope, Empty, Loading, PageHeader, Seg, StageBadge, ago, dateTimeAr } from './ui';

type ViewType = 'myday' | 'table' | 'kanban';
type Quick = 'all' | 'new' | 'today' | 'overdue';

const sourceLabel = (v?: string) => LEAD_SOURCES.find((s) => s.value === v)?.labelAr || v || '';
const regionLabel = (v?: string) => REGIONS.find((r) => r.value === v)?.labelAr || v || '';

export default function CRMPage() {
  const { isAdmin, isStaff, profile, loading: authLoading } = useAuth();
  const searchParams = useSearchParams();
  const supabase = useMemo(() => createClient(), []);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 30;
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [pipelineFilter, setPipelineFilter] = useState<string | undefined>();
  const [quick, setQuick] = useState<Quick>('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [regionFilter, setRegionFilter] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState('all');

  // Sheet & modals
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [viewType, setViewType] = useState<ViewType>('kanban');
  const viewInitRef = useRef(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [boardKey, setBoardKey] = useState(0);

  // US7: non-leaders land on "My Day"; leaders/managers keep the board.
  useEffect(() => {
    if (viewInitRef.current || authLoading || !profile) return;
    viewInitRef.current = true;
    setViewType(isStaff ? 'kanban' : 'myday');
  }, [authLoading, isStaff, profile]);

  // Bulk actions (US9) — list multi-select
  const [selecting, setSelecting] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [owners, setOwners] = useState<{ id: string; name: string }[]>([]);
  const [bulkAssignUser, setBulkAssignUser] = useState('');
  const [bulkStage, setBulkStage] = useState('');
  const [bulkLostReason, setBulkLostReason] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    if (!isStaff) return;
    supabase.from('profiles').select('id, name').order('name')
      .then(({ data }) => setOwners((data || []) as { id: string; name: string }[]));
  }, [isStaff, supabase]);

  // Quick chips «متابعة النهارده» / «متأخرة» come from each lead's open
  // next-step task (tasks.status = pending), the same source My Day uses.
  const [todayIds, setTodayIds] = useState<string[]>([]);
  const [overdueIds, setOverdueIds] = useState<string[]>([]);
  const loadTaskIds = useCallback(async () => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(); end.setHours(23, 59, 59, 999);
    const now = new Date().toISOString();
    const base = () => supabase.from('tasks').select('lead_id').eq('status', 'pending').not('lead_id', 'is', null);
    const [t, o] = await Promise.all([
      base().gte('due_date', start.toISOString()).lte('due_date', end.toISOString()).limit(1000),
      base().lt('due_date', now).limit(1000),
    ]);
    const uniq = (rows: { lead_id: string | null }[] | null) => Array.from(new Set((rows || []).map((r) => r.lead_id).filter(Boolean) as string[]));
    setTodayIds(uniq(t.data as { lead_id: string | null }[] | null));
    setOverdueIds(uniq(o.data as { lead_id: string | null }[] | null));
  }, [supabase]);
  useEffect(() => { loadTaskIds(); }, [loadTaskIds]);

  // Stage counts for the chips (Egyptian book, not archived).
  const [stageCounts, setStageCounts] = useState<Record<string, number>>({});
  const loadCounts = useCallback(async () => {
    const res = await Promise.all(PIPELINE_STAGES.map((s) =>
      supabase.from('leads').select('id', { count: 'exact', head: true })
        .eq('country', 'EG').is('archived_at', null).eq('pipeline_stage', s.value)));
    const c: Record<string, number> = {};
    PIPELINE_STAGES.forEach((s, i) => { c[s.value] = res[i].count ?? 0; });
    setStageCounts(c);
  }, [supabase]);
  useEffect(() => { loadCounts(); }, [loadCounts]);

  const quickIds = quick === 'today' ? todayIds : quick === 'overdue' ? overdueIds : null;

  const boardFilters: BoardFilters = useMemo(() => ({
    source: sourceFilter !== 'all' ? sourceFilter : undefined,
    region: regionFilter !== 'all' ? regionFilter : undefined,
    owner: ownerFilter !== 'all' ? ownerFilter : undefined,
    onlyNew: quick === 'new',
    leadIds: quickIds,
  }), [sourceFilter, regionFilter, ownerFilter, quick, quickIds]);

  // Open a specific lead when arriving via ?lead=<id> (e.g. from a notification).
  useEffect(() => {
    const leadId = searchParams.get('lead');
    if (!leadId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('leads')
        .select('*, assigned_user:profiles!leads_assigned_to_user_fkey(id, name)')
        .eq('id', leadId)
        .single();
      if (!cancelled && data) {
        setSelectedLead(data as Lead);
        setDrawerOpen(true);
      }
    })();
    return () => { cancelled = true; };
  }, [searchParams, supabase]);

  const fetchLeads = useCallback(async (p = 1) => {
    if (viewType !== 'table') return;
    setLoading(true);
    try {
      if (quickIds && quickIds.length === 0) { setLeads([]); setTotal(0); return; }
      let query = supabase
        .from('leads')
        .select('*, assigned_user:profiles!leads_assigned_to_user_fkey(id, name)', { count: 'exact' })
        // The Egyptian book. RLS hides the other market from staff, but admins
        // see both, so say it explicitly or /crm and /crm-ksa would match.
        .eq('country', 'EG');
      if (!debounced) query = query.is('archived_at', null);
      if (debounced) {
        const safe = debounced.replace(/[,()\*]/g, ' ').trim();
        if (safe) query = query.or(`name.ilike.%${safe}%,company.ilike.%${safe}%,phone.ilike.%${safe}%`);
      }
      if (pipelineFilter) query = query.eq('pipeline_stage', pipelineFilter);
      if (quick === 'new') query = query.eq('pipeline_stage', 'NEW');
      if (sourceFilter !== 'all') query = query.eq('source', sourceFilter);
      if (regionFilter !== 'all') query = query.eq('region', regionFilter);
      if (ownerFilter === 'none') query = query.is('assigned_to_user', null);
      else if (ownerFilter !== 'all') query = query.eq('assigned_to_user', ownerFilter);
      if (quickIds) query = query.in('id', quickIds);
      query = query.order('updated_at', { ascending: false }).range((p - 1) * pageSize, p * pageSize - 1);

      const { data, count, error } = await query;
      if (error) throw error;
      setLeads((data || []) as Lead[]);
      setTotal(count || 0);
    } catch {
      message.error('فشل تحميل العملاء');
    } finally {
      setLoading(false);
    }
  }, [viewType, supabase, debounced, pipelineFilter, quick, sourceFilter, regionFilter, ownerFilter, quickIds]);

  useEffect(() => { setPage(1); fetchLeads(1); }, [fetchLeads]);

  const refreshAll = () => {
    fetchLeads(page);
    loadCounts();
    loadTaskIds();
    setBoardKey((k) => k + 1);
  };

  const runBulk = async (action: 'claim' | 'assign' | 'advance', payload: Record<string, unknown> = {}) => {
    if (selectedRowKeys.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await fetch('/api/leads/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedRowKeys, action, ...payload }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403) { message.error('غير مسموح — للقادة والمديرين فقط'); return; }
      if (!res.ok) { message.error(data.error || 'فشل الإجراء الجماعي'); return; }
      const c = data.counts || {};
      const failed = (c.error || 0) + (c.not_found || 0);
      message.success(`تم: ${c.ok || 0}${c.already_taken ? ` · مأخوذ مسبقًا: ${c.already_taken}` : ''}${failed ? ` · فشل: ${failed}` : ''}`);
      setSelectedRowKeys([]);
      refreshAll();
    } finally {
      setBulkBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    const { error } = await supabase.from('leads').delete().eq('id', id);
    if (error) message.error('فشل حذف العميل');
    else { message.success('تم حذف العميل'); refreshAll(); }
  };

  const openLead = (lead: Lead) => { setSelectedLead(lead); setDrawerOpen(true); };
  const allCount = Object.values(stageCounts).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(total / pageSize));

  const rowMenu = (record: Lead): MenuProps['items'] => {
    const items: MenuProps['items'] = [
      { key: 'view', label: 'فتح', onClick: () => openLead(record) },
      { key: 'boq', label: <Link href={`/boq?leadId=${record.id}`}>إنشاء مقايسة</Link> },
      { key: 'edit', label: 'تعديل', onClick: () => { setEditingLead(record); setModalOpen(true); } },
    ];
    if (isAdmin) {
      items.push({ type: 'divider' });
      items.push({
        key: 'delete', danger: true,
        label: (
          <Popconfirm title="حذف العميل نهائيًا؟" okText="حذف" cancelText="إلغاء" onConfirm={() => handleDelete(record.id)}>
            <span>حذف</span>
          </Popconfirm>
        ),
      });
    }
    return items;
  };

  return (
    <CrmScope>
      <PageHeader
        title="العملاء"
        subtitle={`${allCount || total} عميل${overdueIds.length ? ` · ${overdueIds.length} متابعة متأخرة` : ''}`}
        actions={<>
          <Seg<ViewType> value={viewType} onChange={(v) => { setViewType(v); setSelecting(false); setSelectedRowKeys([]); }} options={[
            { value: 'table', label: 'قائمة' },
            { value: 'kanban', label: 'لوحة' },
            { value: 'myday', label: 'يومي' },
          ]} />
          <Link href="/my-leads" className="crm-btn crm-btn-soft">عملائي</Link>
          <button className="crm-btn crm-btn-soft" onClick={() => setImportModalOpen(true)} title="استيراد مجمع"><Upload size={16} /></button>
          <button className="crm-btn crm-btn-primary" onClick={() => { setEditingLead(null); setModalOpen(true); }}><Plus size={17} />عميل</button>
        </>}
      />

      {viewType !== 'myday' && (
        <div className="space-y-3 mb-4">
          <div className="relative">
            <Search size={17} className="absolute right-3.5 top-1/2 -translate-y-1/2 crm-faint" />
            <input
              className="crm-input !pr-10"
              placeholder="ابحث بالاسم أو الرقم أو الشركة"
              value={search}
              onChange={(e) => {
                const val = e.target.value;
                setSearch(val);
                if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
                searchDebounceRef.current = setTimeout(() => setDebounced(val.trim()), 300);
              }}
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button className="crm-chip" data-on={quick === 'all'} onClick={() => setQuick('all')}>الكل</button>
            <button className="crm-chip" data-on={quick === 'new'} onClick={() => setQuick('new')}>جديد <span className="opacity-60">{stageCounts.NEW ?? ''}</span></button>
            <button className="crm-chip" data-on={quick === 'today'} onClick={() => setQuick('today')}>متابعة النهارده {todayIds.length ? <span className="opacity-60">{todayIds.length}</span> : null}</button>
            <button className="crm-chip" data-on={quick === 'overdue'} onClick={() => setQuick('overdue')}><AlarmClock size={13} />متأخرة {overdueIds.length ? `(${overdueIds.length})` : ''}</button>
            {viewType === 'table' && <span className="w-px mx-1 shrink-0" style={{ background: 'var(--crm-line)' }} />}
            {viewType === 'table' && PIPELINE_STAGES.map((s) => (
              <button key={s.value} className="crm-chip" data-on={pipelineFilter === s.value}
                onClick={() => setPipelineFilter(pipelineFilter === s.value ? undefined : s.value)}>
                {s.labelAr} <span className="opacity-60">{stageCounts[s.value] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap items-center">
            {isStaff && (
              <select className="crm-input" value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)}>
                <option value="all">كل المسؤولين</option>
                <option value="none">بدون مسؤول</option>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            )}
            <select className="crm-input" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
              <option value="all">كل المصادر</option>
              {LEAD_SOURCES.map((s) => <option key={s.value} value={s.value}>{s.labelAr}</option>)}
            </select>
            <select className="crm-input" value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)}>
              <option value="all">كل المناطق</option>
              {REGIONS.map((r) => <option key={r.value} value={r.value}>{r.labelAr}</option>)}
            </select>
            {viewType === 'table' && (
              <button className="crm-btn crm-btn-soft crm-btn-sm mr-auto" data-on={selecting}
                onClick={() => { setSelecting(!selecting); setSelectedRowKeys([]); }}>
                <CheckSquare size={14} />{selecting ? 'إلغاء التحديد' : 'تحديد'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bulk action bar (US9) */}
      {viewType === 'table' && selecting && selectedRowKeys.length > 0 && (
        <div className="crm-card p-3 mb-3 flex flex-wrap items-center gap-2 crm-fade-in">
          <span className="font-medium text-[14px] px-1">محدد: {selectedRowKeys.length}</span>
          <button className="crm-btn crm-btn-soft crm-btn-sm" disabled={bulkBusy} onClick={() => runBulk('claim')}>استلام</button>
          {isStaff && (
            <>
              <span className="w-px h-6" style={{ background: 'var(--crm-line)' }} />
              <select className="crm-input" value={bulkAssignUser} onChange={(e) => setBulkAssignUser(e.target.value)}>
                <option value="">تعيين لـ…</option>
                {owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
              <button className="crm-btn crm-btn-primary crm-btn-sm" disabled={!bulkAssignUser || bulkBusy}
                onClick={() => runBulk('assign', { assigned_to_user: bulkAssignUser })}>تعيين</button>
              <span className="w-px h-6" style={{ background: 'var(--crm-line)' }} />
              <select className="crm-input" value={bulkStage} onChange={(e) => setBulkStage(e.target.value)}>
                <option value="">نقل لمرحلة…</option>
                {/* Quote and deal values differ per lead, so QUOTED / WON are moved one by one. */}
                {PIPELINE_STAGES.filter((s) => s.value !== 'QUOTED' && s.value !== 'WON')
                  .map((s) => <option key={s.value} value={s.value}>{s.labelAr}</option>)}
              </select>
              {bulkStage === 'LOST' && (
                <select className="crm-input" value={bulkLostReason} onChange={(e) => setBulkLostReason(e.target.value)}>
                  <option value="">سبب الخسارة…</option>
                  {LOST_REASONS.map((r) => <option key={r.value} value={r.value}>{r.labelAr}</option>)}
                </select>
              )}
              <button className="crm-btn crm-btn-soft crm-btn-sm"
                disabled={!bulkStage || bulkBusy || (bulkStage === 'LOST' && !bulkLostReason)}
                onClick={() => runBulk('advance', bulkStage === 'LOST'
                  ? { pipeline_stage: bulkStage, lost_reason: bulkLostReason }
                  : { pipeline_stage: bulkStage })}>نقل</button>
            </>
          )}
        </div>
      )}

      {viewType === 'myday' ? (
        <div>
          <MyDayList onOpen={openLead} reloadToken={boardKey} />
        </div>
      ) : viewType === 'table' ? (
        loading ? <Loading /> : leads.length === 0 ? (
          <Empty icon={<Users size={22} />} title="مفيش عملاء هنا" text={debounced ? 'جرّب بحث تاني' : 'أول ما عميل يسجل أو تضيفه هيظهر هنا'}
            action={<button className="crm-btn crm-btn-primary" onClick={() => { setEditingLead(null); setModalOpen(true); }}><Plus size={17} />عميل جديد</button>} />
        ) : (
          <>
            <div className="crm-card overflow-hidden">
              {leads.map((l) => {
                const checked = selectedRowKeys.includes(l.id);
                return (
                  <div key={l.id} className="crm-row" onClick={() => {
                    if (selecting) setSelectedRowKeys(checked ? selectedRowKeys.filter((k) => k !== l.id) : [...selectedRowKeys, l.id]);
                    else openLead(l);
                  }}>
                    {selecting && <input type="checkbox" readOnly checked={checked} className="w-4 h-4 accent-black shrink-0" />}
                    <Avatar name={l.name} size={38} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[15px] truncate">{l.name}</span>
                        {(l.pipeline_stage || 'NEW') === 'NEW' && <span className="crm-dot" style={{ background: 'var(--crm-blue)' }} />}
                        {overdueIds.includes(l.id) && <span className="text-[11.5px] font-medium" style={{ color: '#E0342B' }}>متأخرة</span>}
                      </div>
                      <div className="text-[13px] crm-sub truncate">
                        {[l.company, sourceLabel(l.source), regionLabel(l.region), isStaff ? (l.assigned_user?.name || 'بدون مسؤول') : null].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                    <div className="hidden sm:flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      {l.phone && <a href={`tel:${l.phone}`} className="crm-icon-btn" style={{ color: 'var(--crm-blue)' }} title="اتصال"><Phone size={15} /></a>}
                      {l.phone && <a href={getWhatsAppUrl(l.phone)} target="_blank" rel="noopener noreferrer" className="crm-icon-btn" style={{ color: 'var(--crm-green)' }} title="واتساب"><MessageCircle size={15} /></a>}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <StageBadge stage={l.pipeline_stage} />
                      <span className="text-[12px] crm-faint" title={dateTimeAr(l.updated_at)}>{ago(l.created_at)}</span>
                    </div>
                    <div onClick={(e) => e.stopPropagation()}>
                      <Dropdown menu={{ items: rowMenu(l) }} trigger={['click']}>
                        <button className="crm-icon-btn !bg-transparent crm-sub" aria-label="إجراءات"><MoreHorizontal size={16} /></button>
                      </Dropdown>
                    </div>
                  </div>
                );
              })}
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-center gap-3 mt-4 text-[13.5px] crm-sub">
                <button className="crm-icon-btn" disabled={page <= 1} onClick={() => { const p = page - 1; setPage(p); fetchLeads(p); }} aria-label="السابق"><ChevronRight size={16} /></button>
                <span>صفحة {page} من {pages} · {total} عميل</span>
                <button className="crm-icon-btn" disabled={page >= pages} onClick={() => { const p = page + 1; setPage(p); fetchLeads(p); }} aria-label="التالي"><ChevronLeft size={16} /></button>
              </div>
            )}
          </>
        )
      ) : (
        <KanbanView
          key={boardKey}
          search={debounced}
          country="EG"
          filters={boardFilters}
          onLeadClick={openLead}
        />
      )}

      <LeadDrawer
        lead={selectedLead}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onEdit={(lead: Lead) => { setDrawerOpen(false); setEditingLead(lead); setModalOpen(true); }}
        onAssigned={refreshAll}
      />

      <LeadFormModal
        open={modalOpen}
        lead={editingLead}
        defaultCountry="EG"
        onClose={() => { setModalOpen(false); setEditingLead(null); }}
        onSaved={() => { setModalOpen(false); setEditingLead(null); refreshAll(); }}
      />

      <ImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImportComplete={() => { setImportModalOpen(false); refreshAll(); }}
      />
    </CrmScope>
  );
}
