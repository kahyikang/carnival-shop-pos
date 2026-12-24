const rejection = /^(Invalid sale fields|Invalid basket|Invalid quantity|Duplicate item code|Unavailable stock:|Basket exceeds|Not an eligible gacha prize:|Gacha (daily limit reached|pool quantity unavailable):|Promotion not applicable|Price or promotion changed\.|Item code changed or was reused\.)/;

export class RpcError extends Error {
  constructor(message, {rejected = false} = {}) {
    super(message);
    this.rejected = rejected;
  }
}

export function createRpc(config, {fetchImpl = globalThis.fetch, timeoutMs = 15000} = {}) {
  return async (name, args = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(config.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/' + name, {
        method:'POST', headers:{apikey:config.publishableKey, 'Content-Type':'application/json'},
        body:JSON.stringify(args), signal:controller.signal,
      });
      let result;
      try { result = await response.json(); }
      catch { throw new RpcError('The database response could not be read.'); }
      if (!response.ok || result?.error) {
        const message = result?.error || result?.message || 'Database request failed.';
        const error = new RpcError(message, {rejected:['pos_checkout','pos_checkout_dated'].includes(name) && response.status === 400 &&
          result?.code === 'P0001' && rejection.test(message)});
        if(['pos_admin_mutate','pos_admin_request'].includes(name) && result?.status === 'rejected') error.result = result;
        throw error;
      }
      return result;
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError(error.name === 'AbortError' ? 'The database request timed out.' : 'The database connection was interrupted.');
    } finally { clearTimeout(timer); }
  };
}

function validateRequest(request) {
  return request && typeof request.p_id === 'string' &&
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(request.p_id) &&
    Number.isSafeInteger(request.p_expected_total) && request.p_expected_total >= 0 &&
    Array.isArray(request.p_items) && request.p_items.length > 0 &&
    request.p_items.every(item => typeof item.code === 'string' && Number.isSafeInteger(item.qty) && item.qty > 0);
}

function matchesResult(result, request) {
  return result?.id === request.p_id && result.total_cents === request.p_expected_total &&
    ['completed', 'cancelled'].includes(result.status);
}

export class CheckoutSession {
  pending = null;
  busy = false;
  storageError = '';

  constructor({storage, key, send, history, legacyStorage}) {
    Object.assign(this, {storage, key, send, history});
    try {
      this.reload();
      const legacy = legacyStorage?.getItem('pendingSale');
      if (!this.pending && legacy && legacy !== 'null') {
        const request = JSON.parse(legacy);
        if (!validateRequest(request)) throw new Error('Invalid saved checkout');
        this.pending = {version:1, request, snapshot:null, attempted:true};
        this.persist();
        legacyStorage.removeItem('pendingSale');
      }
    } catch { this.storageError = 'Saved checkout information could not be read or saved. Keep this browser data and ask a supervisor to reconcile it before taking another sale.'; }
  }

  reload() {
    const raw = this.storage.getItem(this.key);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.version !== 1 || !validateRequest(saved.request)) throw new Error('Invalid saved checkout');
    // Anything recovered from storage may already have reached the database.
    this.pending = {...saved, attempted:true};
  }

  persist() {
    try { this.storage.setItem(this.key, JSON.stringify(this.pending)); }
    catch {
      this.storageError = 'Checkout could not be saved on this device. No new request will be sent until browser storage is available.';
      throw new Error(this.storageError);
    }
  }

  resolve(sale) {
    const pending = this.pending;
    try { this.storage.removeItem(this.key); }
    catch {
      this.storageError = 'The outcome is confirmed, but saved checkout information could not be cleared. Retry this same transaction after browser storage is available.';
      return {kind:'confirmed', sale, pending, cleared:false};
    }
    this.pending = null;
    this.storageError = '';
    return {kind:'confirmed', sale, pending, cleared:true};
  }

  async submit(input) {
    if (this.busy) return {kind:'busy'};
    this.busy = true;
    try {
      if (this.storageError) return {kind:'storage-error', message:this.storageError};
      try { this.reload(); }
      catch { this.storageError = 'Saved checkout information is unreadable. Ask a supervisor to reconcile it; do not clear browser data.'; return {kind:'storage-error', message:this.storageError}; }
      if (!this.pending) {
        if (!validateRequest(input?.request)) throw new Error('Invalid checkout request.');
        this.pending = {version:1, ...structuredClone(input), attempted:false};
      } else if (input && input.request.p_id !== this.pending.request.p_id) {
        return {kind:'pending', message:'Another checkout is pending on this device. Check that transaction before starting a new order.'};
      }
      const hadEarlierAttempt = this.pending.attempted;
      this.pending.attempted = true;
      try { this.persist(); }
      catch { return {kind:'storage-error', message:this.storageError}; }
      try {
        const sale = await this.send(structuredClone(this.pending.request));
        if (!matchesResult(sale, this.pending.request)) throw new RpcError('The checkout response did not confirm this order.');
        return this.resolve(sale);
      } catch (error) {
        // Only a known SQL rollback on the first attempt proves that no sale was recorded.
        // Once an earlier attempt is uncertain, even a failed retry must retain its identity.
        if (error.rejected && !hadEarlierAttempt) {
          const resolved = this.resolve(null);
          return {...resolved, kind:resolved.cleared ? 'rejected' : 'storage-error', message:error.message};
        }
        return {kind:'uncertain', message:error.message};
      }
    } finally { this.busy = false; }
  }

  async reconcile() {
    if (this.busy || !this.pending) return {kind:'busy'};
    this.busy = true;
    try {
      const sales = await this.history();
      if (!Array.isArray(sales)) throw new Error('Sales history could not be read.');
      const sale = sales.find(sale => sale.id === this.pending.request.p_id);
      if (!matchesResult(sale, this.pending.request)) return {kind:'uncertain', message:'This order is not yet confirmed in sales history. Keep it pending and retry the same transaction.'};
      return this.resolve(sale);
    } catch (error) { return {kind:'uncertain', message:error.message}; }
    finally { this.busy = false; }
  }
}
