const { readJson, writeJson, isPlainObject } = require('./util');

class JsonCollection {
  constructor({ file, normalize, defaults = [] }) {
    this.file = file;
    this.normalize = normalize;
    this.defaults = defaults;
    this.items = [];
  }

  async init() {
    const loaded = await readJson(this.file, null);
    const list = Array.isArray(loaded) ? loaded : this.defaults;
    this.items = list.map((item) => this.normalize(item));
    return this;
  }

  list() {
    return this.items;
  }

  get(id) {
    return this.items.find((item) => item.id === id) || null;
  }

  async save() {
    await writeJson(this.file, this.items, 0o600);
  }

  async add(item) {
    const normalized = this.normalize(item);
    this.items.push(normalized);
    await this.save();
    return normalized;
  }

  async update(id, patch) {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return null;
    const merged = isPlainObject(patch) ? { ...this.items[index], ...patch, id } : this.items[index];
    this.items[index] = this.normalize(merged);
    await this.save();
    return this.items[index];
  }

  async remove(id) {
    const next = this.items.filter((item) => item.id !== id);
    if (next.length === this.items.length) return false;
    this.items = next;
    await this.save();
    return true;
  }

  async replace(items) {
    this.items = items.map((item) => this.normalize(item));
    await this.save();
    return this.items;
  }
}

module.exports = { JsonCollection };
