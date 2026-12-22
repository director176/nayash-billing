# Nayash Group billing

Live at https://billing.nayash.in — Nayash Invoice Studio (invoices, receipts, client links, vendor bills, POs, site passes, CA pack).

- This repo is the source. Edit `index.html` and `nis-sync.js` here; rebuilding from an older copy would undo the 1.261222.1 fixes.
- Data lives in Supabase (`nis_docs` and related tables). Only the **publishable** key is in code. Bank details, PAN and client details are never committed.
- Version is `MAJOR.YYMMDD.N`, set only in `version.js` with a one-line note. The offline cache follows it.
