-- Migration: Create concise hot_leads_callresults table for storing call results
CREATE TABLE IF NOT EXISTS public.hot_leads_callresults (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id UUID REFERENCES public.hot_leads(id) ON DELETE CASCADE,
    call_id TEXT UNIQUE,
    call_summary TEXT,
    transcript TEXT,
    call_successful BOOLEAN DEFAULT FALSE,
    in_voicemail BOOLEAN DEFAULT FALSE,
    user_sentiment TEXT,
    outcome TEXT,
    start_timestamp TIMESTAMPTZ,
    end_timestamp TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hot_leads_callresults_customer_id ON public.hot_leads_callresults(customer_id);
CREATE INDEX IF NOT EXISTS idx_hot_leads_callresults_call_id ON public.hot_leads_callresults(call_id);

-- Enable Row Level Security (RLS) — locked strictly to service_role
ALTER TABLE public.hot_leads_callresults ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public insert to hot_leads_callresults" ON public.hot_leads_callresults;
DROP POLICY IF EXISTS "Allow service role full access on hot_leads_callresults" ON public.hot_leads_callresults;
DROP POLICY IF EXISTS "Allow authenticated read on hot_leads_callresults" ON public.hot_leads_callresults;
CREATE POLICY "Allow service role full access on hot_leads_callresults" ON public.hot_leads_callresults
    FOR ALL TO service_role USING (true) WITH CHECK (true);
