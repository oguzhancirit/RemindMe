// Durable Objects that hold the app's state on the server.
//
// DeviceStore — one instance per device code. Every read and write for that device runs
//   inside it, one at a time, against strongly consistent storage. A tick from a
//   notification's "Done" button is therefore always seen by the next push check (the old
//   KV store could serve a stale copy for up to a minute), and writes no longer count
//   against KV's 1,000-writes-a-day free limit.
// Registry — a single instance listing the device codes the minute cron visits.
//
// Data written by older versions in KV is copied in on first access, then removed from KV.
import { DurableObject } from "cloudflare:workers";
import { applySync, applyDone, applySnooze, duePushes, isAbandoned } from "./logic.js";
import { sendPush } from "./webpush.js";

const vapidFromEnv = (env) => ({
  publicKey: env.VAPID_PUBLIC_KEY,
  privateKey: env.VAPID_PRIVATE_KEY,
  subject: env.VAPID_SUBJECT || "mailto:remindme@example.com",
});

export class DeviceStore extends DurableObject {
  async load(id) {
    let dev = await this.ctx.storage.get("dev");
    if (dev === undefined && this.env.REMINDERS) {
      dev = (await this.env.REMINDERS.get(`dev:${id}`, "json")) || null; // one-time move from KV
      if (dev) {
        await this.ctx.storage.put("dev", dev);
        await this.env.REMINDERS.delete(`dev:${id}`);
      }
    }
    return dev || null;
  }
  async save(dev) {
    dev.updatedAt = Date.now();
    await this.ctx.storage.put("dev", dev);
  }

  async sync(id, body) {
    const prev = await this.load(id);
    const dev = applySync(prev || {}, body);
    await this.save(dev);
    return { isNew: !prev, dev };
  }
  async read(id) { return this.load(id); }
  async markDone(id, body) {
    const dev = await this.load(id);
    if (!dev) return { error: "unknown device" };
    const next = applyDone(dev, body);
    if (!next) return { error: "bad slot" };
    await this.save(next);
    return { done: next.done };
  }
  async snooze(id, body) {
    const dev = await this.load(id);
    if (!dev) return { error: "unknown device" };
    const { dev: next, at } = applySnooze(dev, body);
    await this.save(next);
    return { at };
  }
  async wipe() { await this.ctx.storage.deleteAll(); }

  async test(id) {
    const dev = await this.load(id);
    if (!dev?.subscription) return { status: 404 };
    const res = await sendPush(dev.subscription, { title: "RemindMe", body: "Notifications are working 🎉", tag: `test-${Date.now()}`, test: true, device: id }, vapidFromEnv(this.env));
    return { status: res.status, ok: res.ok };
  }

  // The minute check for this device. Returns { abandoned } so the cron can forget it.
  async tick(id, scheduledTime) {
    const dev = await this.load(id);
    if (!dev) return { abandoned: true };
    if (isAbandoned(dev)) { await this.wipe(); return { abandoned: true }; }
    if (!dev.subscription) return {};
    const vapid = vapidFromEnv(this.env);
    const { pushes, snoozesLeft } = duePushes(dev, id, scheduledTime);
    let gone = false;
    for (const p of pushes) {
      try {
        const res = await sendPush(dev.subscription, p, vapid);
        if (res.status === 404 || res.status === 410) { gone = true; break; }
        if (!res.ok) console.log(`push ${id} -> ${res.status} ${await res.text()}`);
      } catch (e) { console.log(`push ${id} failed: ${e}`); }
    }
    if (gone) { dev.subscription = null; await this.save(dev); }
    else if (snoozesLeft) { dev.snoozes = snoozesLeft; await this.save(dev); }
    return { sent: pushes.length };
  }
}

export class Registry extends DurableObject {
  async list() {
    let ids = await this.ctx.storage.get("ids");
    if (ids === undefined) { // first run: take over the device list kept in KV
      ids = (this.env.REMINDERS && (await this.env.REMINDERS.get("devices", "json"))) || [];
      await this.ctx.storage.put("ids", ids);
    }
    return ids;
  }
  async add(id) {
    const ids = await this.list();
    if (!ids.includes(id)) { ids.push(id); await this.ctx.storage.put("ids", ids); }
  }
  async remove(id) {
    const ids = (await this.list()).filter((x) => x !== id);
    await this.ctx.storage.put("ids", ids);
  }
}
