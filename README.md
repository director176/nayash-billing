# Nayash Group billing

Live at https://billing.nayashgroup.com — Nayash Invoice Studio (invoices, receipts, client links, vendor bills, POs, site passes, CA pack).

- Built from Claude's invoice studio by `build_hosted.py` (not in this repo).
- Data lives in Supabase (`nis_docs` and related tables). Only the **publishable** key is in code. Bank details, PAN and client details are never committed.
- Bump `nis-vN` in `sw.js` on every release, or phones keep the old app.
