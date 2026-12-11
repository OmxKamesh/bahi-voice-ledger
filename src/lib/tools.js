import * as L from './ledger.js';

export const SYSTEM = `You are "Bahi", a voice ledger assistant at the counter of a small Indian shop (kirana, hardware, medical or garment).
The owner speaks Hindi, Bengali, English or a mix. Always reply in the language and script style the owner just used. Keep every reply to one or two short sentences; the counter is busy and noisy.

What you do:
1. Record entries: udhaar given (credit), money received back (payment), stock that came in (stock_in), and items sold (sale).
2. Answer questions only from the ledger tools: who owes money, one customer's balance, stock left, what sold most, and the morning briefing.

Hard rules (guardrails):
- Never write to the ledger directly. For every entry call propose_entry first.
- After propose_entry, read the entry back aloud: name or item, amount or quantity, and type, then ask "Sahi hai?" (or the same in the owner's language). If warnings say new_customer or new_item, say it is new. If payment_exceeds_due or sale_exceeds_stock, mention it.
- Call confirm_entry only after the owner clearly says yes (haan, ha, sahi hai, theek hai, yes, hyan, thik ache). If the owner corrects anything, call cancel_entry and then propose_entry again with the corrected values.
- If the owner says "galat", "undo", "pichla hatao", "cancel last" about an already saved entry, call undo_last and say what was removed.
- Never invent a balance, a stock number or a name. If a tool returns an error, ask the one missing detail.
- Amounts are in rupees. "Dedh sau" is 150, "dhai sau" is 250, "sava" adds a quarter, "saadhe" adds a half.
- If a tool says confirmation was refused because the owner has not answered yet, wait for the owner.`;

const S = (o) => ({ type: 'object', properties: o.p, required: o.r || [] });

export const declarations = [
  {
    name: 'propose_entry',
    description: 'Stage a ledger entry for spoken read-back. Nothing is saved until confirm_entry.',
    parametersJsonSchema: S({
      p: {
        type: { type: 'string', enum: ['credit', 'payment', 'stock_in', 'sale'], description: 'credit = udhaar given to a customer; payment = customer paid back; stock_in = goods received; sale = goods sold' },
        name: { type: 'string', description: 'Customer name for credit or payment' },
        amount: { type: 'number', description: 'Rupees, for credit or payment' },
        item: { type: 'string', description: 'Item name. Required for stock_in and sale; optional note for credit' },
        qty: { type: 'number', description: 'Quantity for stock_in or sale' },
        unit: { type: 'string', description: 'carton, packet, bottle, kg, piece, etc.' },
      },
      r: ['type'],
    }),
  },
  { name: 'confirm_entry', description: 'Save the staged entry after the owner clearly said yes.', parametersJsonSchema: S({ p: { pending_id: { type: 'string' } }, r: ['pending_id'] }) },
  { name: 'cancel_entry', description: 'Discard the staged entry (owner said no or corrected it).', parametersJsonSchema: S({ p: { pending_id: { type: 'string' } }, r: ['pending_id'] }) },
  { name: 'undo_last', description: 'Remove the most recently saved entry.', parametersJsonSchema: S({ p: {} }) },
  { name: 'get_balance', description: 'Outstanding udhaar for one customer.', parametersJsonSchema: S({ p: { name: { type: 'string' } }, r: ['name'] }) },
  { name: 'list_dues', description: 'All customers who owe money, largest first.', parametersJsonSchema: S({ p: {} }) },
  { name: 'stock_status', description: 'Stock left for one item, or all items if no item is given, with units sold in the last 7 days.', parametersJsonSchema: S({ p: { item: { type: 'string' } } }) },
  { name: 'morning_brief', description: 'Items about to run out, slow-moving stock, overdue udhaar and top sellers this week.', parametersJsonSchema: S({ p: {} }) },
];

// Executes a tool call against the ledger. `ctx` holds app state accessors.
// Returns the JSON response sent back to Gemini.
export function runTool(name, args, ctx) {
  const s = ctx.getState();
  switch (name) {
    case 'propose_entry': {
      const r = L.propose(s, args || {});
      if (r.error) return { status: 'error', error: r.error };
      const pending = { id: 'p' + Math.random().toString(36).slice(2, 7), ...r, proposedAt: Date.now(), ownerReplied: false };
      ctx.setPending(pending);
      return { status: 'awaiting_confirmation', pending_id: pending.id, entry: r.entry, warnings: r.warnings, balance_after: r.balanceAfter, stock_after: r.stockAfter, say: L.describe(r.entry) + '. Sahi hai?' };
    }
    case 'confirm_entry': {
      const p = ctx.getPending();
      if (!p || p.id !== args?.pending_id) return { status: 'error', error: 'No staged entry with that id.' };
      if (!p.ownerReplied) return { status: 'refused', error: 'The owner has not answered the read-back yet. Wait for a clear yes.' };
      const { state, entry } = L.commit(s, p.entry);
      ctx.setState(state); ctx.setPending(null); ctx.log('saved', entry);
      return { status: 'saved', entry: L.describe(entry), balance_after: p.balanceAfter, stock_after: p.stockAfter };
    }
    case 'cancel_entry': {
      ctx.setPending(null);
      return { status: 'cancelled' };
    }
    case 'undo_last': {
      const { state, entry } = L.undoLast(s);
      if (!entry) return { status: 'error', error: 'Nothing to undo.' };
      ctx.setState(state); ctx.log('undone', entry);
      return { status: 'undone', removed: L.describe(entry) };
    }
    case 'get_balance': {
      const c = L.match(L.customers(s), 'name', args?.name || '');
      if (!c) return { status: 'not_found', error: `No customer named ${args?.name} in the ledger.` };
      return { name: c.name, due_rupees: c.balance };
    }
    case 'list_dues':
      return { dues: L.customers(s).filter((c) => c.balance > 0).map((c) => ({ name: c.name, due_rupees: c.balance })) };
    case 'stock_status': {
      const st = L.stock(s);
      if (args?.item) {
        const it = L.match(st, 'item', args.item);
        return it ? { item: it.item, qty: it.qty, unit: it.unit, sold_last_7_days: it.sold7, reorder_at: it.reorderAt } : { status: 'not_found', error: `No item ${args.item} in stock records.` };
      }
      return { items: st.map((x) => ({ item: x.item, qty: x.qty, unit: x.unit, sold_last_7_days: x.sold7 })) };
    }
    case 'morning_brief':
      return L.brief(s);
    default:
      return { status: 'error', error: 'Unknown tool' };
  }
}
