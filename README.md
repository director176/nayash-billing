# NAYO, the Nayash Group app

Live at https://billing.nayash.in — NAYO, called Nayash Invoice Studio until version 2 (enquiries, clients, sites, invoices, receipts, client links, vendor bills, POs, site passes, CA pack).

- This repo is the source. Edit `index.html` and `nis-sync.js` here; rebuilding from an older copy would undo the 1.261222.4 fixes.
- Data lives in Supabase (`nis_docs` and related tables). Only the **publishable** key is in code. Bank details, PAN and client details are never committed.
- Version is `MAJOR.YYMMDD.N`: `APP_VER` (with a line in `APP_LOG`) in `index.html`, and the same number in `V` in `sw.js`.
