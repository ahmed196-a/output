-- Create hot_leads table to store prospective client leads from the live demo playground
CREATE TABLE IF NOT EXISTS public.hot_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    number TEXT NOT NULL,
    industry TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Enable Row Level Security (RLS)
-- Public lead creation is routed exclusively through /api/hot-leads using the server service role key.
ALTER TABLE public.hot_leads ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public insert to hot_leads" ON public.hot_leads;
DROP POLICY IF EXISTS "Allow service role full access on hot_leads" ON public.hot_leads;
CREATE POLICY "Allow service role full access on hot_leads" ON public.hot_leads
    FOR ALL TO service_role USING (true) WITH CHECK (true);
