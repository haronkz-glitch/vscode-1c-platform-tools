'use strict';

const fs = require('node:fs');
const PAGE_BYTES = 64 * 1024;

// Buffer the existing row format outside V8's object heap and decode it after both passes.
class PackedRows {
	constructor() {
		this.pages = [];
		this.strings = new Map();
		this.offset = 0;
		this.page = Buffer.allocUnsafe(PAGE_BYTES);
		this.length = 0;
	}

	push(row) {
		if (this.offset + 1 + 9 * row.length > PAGE_BYTES) {
			this.pages.push(this.page.subarray(0, this.offset));
			this.page = Buffer.allocUnsafe(PAGE_BYTES);
			this.offset = 0;
		}
		let at = this.offset;
		this.page[at++] = row.length;
		for (const value of row) {
			if (typeof value === 'number') {
				this.page[at++] = 1;
				at = this.page.writeDoubleLE(value, at);
			} else if (typeof value === 'string') {
				let id = this.strings.get(value);
				if (id === undefined) {
					id = this.strings.size;
					this.strings.set(value, id);
				}
				this.page[at++] = 2;
				at = this.page.writeUInt32LE(id, at);
			} else if (typeof value === 'boolean') {
				this.page[at++] = value ? 3 : 4;
			} else if ((value ?? null) === null) {
				this.page[at++] = 0;
			} else {
				throw Error('Unsupported diagnostic row value');
			}
		}
		this.offset = at;
		this.length++;
	}

	*decode() {
		const strings = [...this.strings.keys()];
		for (const page of [...this.pages, this.page.subarray(0, this.offset)]) {
			for (let at = 0; at < page.length;) {
				const count = page[at++];
				const row = [];
				for (let i = 0; i < count; i++) {
					switch (page[at++]) {
						case 0: row.push(null); break;
						case 1: row.push(page.readDoubleLE(at)); at += 8; break;
						case 2: row.push(strings[page.readUInt32LE(at)]); at += 4; break;
						case 3: row.push(true); break;
						case 4: row.push(false); break;
						default: throw Error('Invalid diagnostic row');
					}
				}
				yield row;
			}
		}
	}
}

function writeTrace(file, value) {
	const output = fs.openSync(file, 'wx');
	let chunk = '';
	function append(text) {
		chunk += text;
		if (chunk.length >= PAGE_BYTES) { fs.writeSync(output, chunk); chunk = ''; }
	}
	function write(item) {
		if (item instanceof PackedRows) {
			append('[');
			let separator = '';
			for (const row of item.decode()) {
				append(separator + JSON.stringify(row));
				separator = ',';
			}
			append(']');
		} else if (item && Object.getPrototypeOf(item) === Object.prototype) {
			append('{');
			let separator = '';
			for (const [name, child] of Object.entries(item)) {
				if (child === undefined) { continue; }
				append(separator + JSON.stringify(name) + ':');
				write(child);
				separator = ',';
			}
			append('}');
		} else {
			append(JSON.stringify(item));
		}
	}
	try { write(value); fs.writeSync(output, chunk); }
	finally { fs.closeSync(output); }
}

module.exports = { PackedRows, writeTrace };
