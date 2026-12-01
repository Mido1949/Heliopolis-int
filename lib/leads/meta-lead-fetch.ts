// Meta's leadgen webhook sends only ids (leadgen_id, form_id, page_id, ad_id),
// never the answers. The name, phone and form answers have to be read from the
// Graph API with a page access token that has leads_retrieval.
// https://developers.facebook.com/docs/marketing-api/guides/lead-ads/retrieving

export interface MetaFieldData {
  name: string;
  values: string[];
}

export interface FetchedMetaLead {
  field_data: MetaFieldData[];
  form_id: string | null;
  ad_id: string | null;
}

export type FetchLeadResult =
  | { ok: true; lead: FetchedMetaLead }
  | { ok: false; reason: 'no_token' | 'http_error' | 'network_error'; detail?: string };

const GRAPH = 'https://graph.facebook.com/v21.0';

export async function fetchMetaLead(
  leadgenId: string,
  token: string | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchLeadResult> {
  if (!token) return { ok: false, reason: 'no_token' };

  const url =
    `${GRAPH}/${encodeURIComponent(leadgenId)}` +
    `?fields=field_data,form_id,ad_id&access_token=${encodeURIComponent(token)}`;

  let res: Response;
  try {
    res = await fetchImpl(url);
  } catch (e) {
    return { ok: false, reason: 'network_error', detail: String(e) };
  }

  if (!res.ok) {
    // Never log the URL: it carries the token.
    const body = await res.text().catch(() => '');
    return { ok: false, reason: 'http_error', detail: `${res.status} ${body.slice(0, 300)}` };
  }

  const json = (await res.json()) as {
    field_data?: MetaFieldData[];
    form_id?: string;
    ad_id?: string;
  };
  return {
    ok: true,
    lead: {
      field_data: Array.isArray(json.field_data) ? json.field_data : [],
      form_id: json.form_id ?? null,
      ad_id: json.ad_id ?? null,
    },
  };
}
