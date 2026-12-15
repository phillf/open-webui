import { describe, expect, it } from 'vitest';

import type { Model } from '$lib/stores';

import {
	computeVisibleRange,
	getConnectionKey,
	getGroupName,
	groupItemsByConnection,
	isGroupEntry,
	itemFlatIndex,
	type SelectorItem
} from '$lib/utils/modelGroups';

function model(overrides: Partial<Model>): Model {
	return overrides as unknown as Model;
}

function item(modelValue: Model, value?: string): SelectorItem {
	return {
		label: modelValue.name,
		value: value ?? modelValue.id,
		model: modelValue
	};
}

describe('getConnectionKey', () => {
	it('prefers a friendly server-provided connection_name', () => {
		expect(
			getConnectionKey(model({ id: 'a', name: 'a', owned_by: 'openai', connection_name: 'Work LLM' }))
		).toBe('name:Work LLM');
	});

	it('trims blank connection_name and falls back to endpoint', () => {
		expect(
			getConnectionKey(
				model({
					id: 'a',
					name: 'a',
					owned_by: 'openai',
					connection_name: '  ',
					source: 'https://api.example.com/v1'
				})
			)
		).toBe('endpoint:https://api.example.com/v1');
	});

	it('separate OpenAI endpoints separate by source', () => {
		const a = model({ id: 'a', name: 'a', owned_by: 'openai', source: 'https://one.test' });
		const b = model({ id: 'b', name: 'b', owned_by: 'openai', source: 'https://two.test' });
		expect(getConnectionKey(a)).toBe('endpoint:https://one.test');
		expect(getConnectionKey(b)).toBe('endpoint:https://two.test');
		expect(getConnectionKey(a)).not.toBe(getConnectionKey(b));
	});

	it('falls back to provider then connection_type then owned_by', () => {
		expect(getConnectionKey(model({ id: 'a', name: 'a', owned_by: 'openai', provider: 'anthropic' }))).toBe(
			'provider:anthropic'
		);
		expect(getConnectionKey(model({ id: 'a', name: 'a', owned_by: 'ollama', connection_type: 'local' }))).toBe(
			'conn:local'
		);
		expect(getConnectionKey(model({ id: 'a', name: 'a', owned_by: 'terminal' }))).toBe('origin:terminal');
	});
});

describe('getGroupName', () => {
	it('uses connection_name when present', () => {
		expect(getGroupName(model({ id: 'a', name: 'a', owned_by: 'openai', connection_name: 'Production' }))).toBe(
			'Production'
		);
	});

	it('falls back through source/provider/connection_type/owned_by', () => {
		expect(
			getGroupName(model({ id: 'a', name: 'a', owned_by: 'terminal', provider: 'anthropic' }))
		).toBe('anthropic');
		expect(getGroupName(model({ id: 'a', name: 'a', owned_by: 'terminal' }))).toBe('terminal');
	});
});

describe('groupItemsByConnection', () => {
	const items = [
		item(model({ id: 'g2m1', name: 'llama3', owned_by: 'ollama', connection_name: 'Local Node' })),
		item(model({ id: 'g1m1', name: 'gpt-4o', owned_by: 'openai', connection_name: 'Work', provider: 'openai' })),
		item(model({ id: 'g1m2', name: 'gpt-4o-mini', owned_by: 'openai', connection_name: 'Work', provider: 'openai' })),
		item(model({ id: 'g3m1', name: 'claude', owned_by: 'openai', connection_name: 'Personal', provider: 'anthropic' }))
	];

	it('groups by connection endpoint and counts', () => {
		const layout = groupItemsByConnection(items, { hideSingleGroup: false });
		expect(layout.groupCount).toBe(3);
		expect(layout.totalRows).toBe(items.length + layout.groupCount);

		const names = layout.entries.filter(isGroupEntry).map((g) => g.name);
		// sorted by name
		expect(names).toEqual(['Local Node', 'Personal', 'Work']);

		const work = layout.entries.filter((e) => !isGroupEntry(e) && e.groupName === 'Work');
		expect(work).toHaveLength(2);
	});

	it('sorts groups by name by default', () => {
		const layout = groupItemsByConnection(items, { hideSingleGroup: false });
		const order = layout.entries.filter(isGroupEntry).map((g) => g.name);
		expect(order).toEqual([...order].sort());
	});

	it('keeps items in their original order within a group', () => {
		const layout = groupItemsByConnection(items, { hideSingleGroup: false });
		const workItems = layout.entries.filter(
			(e): e is Extract<GroupEntry, { type: 'item' }> => !isGroupEntry(e) && e.groupName === 'Work'
		);
		expect(workItems.map((e) => e.item.model.id)).toEqual(['g1m1', 'g1m2']);
	});

	it('flattens item flat indices in order', () => {
		const layout = groupItemsByConnection(items, { hideSingleGroup: false });
		// item 0 (Local Node) -> flat index 1 (after header)
		expect(itemFlatIndex(layout, 0)).toBe(1);
		// item 1 (Work first) -> after Local header+item + Work header
		expect(itemFlatIndex(layout, 1)).toBe(5);
		expect(itemFlatIndex(layout, 2)).toBe(6);
		expect(itemFlatIndex(layout, 3)).toBe(3);
	});

	it('hides the single group so output mirrors a flat list', () => {
		const single = [
			item(model({ id: 'a', name: 'a', owned_by: 'ollama', connection_name: 'Only' })),
			item(model({ id: 'b', name: 'b', owned_by: 'ollama', connection_name: 'Only' }))
		];
		const layout = groupItemsByConnection(single);
		expect(layout.groupCount).toBe(0);
		expect(layout.totalRows).toBe(2);
		// no group entries, both are items
		expect(layout.entries.filter(isGroupEntry)).toHaveLength(0);
		expect(itemFlatIndex(layout, 0)).toBe(0);
		expect(itemFlatIndex(layout, 1)).toBe(1);
	});

	it('does not hide the single group when requested', () => {
		const single = [
			item(model({ id: 'a', name: 'a', owned_by: 'ollama', connection_name: 'Only' }))
		];
		const layout = groupItemsByConnection(single, { hideSingleGroup: false });
		expect(layout.groupCount).toBe(1);
		expect(layout.totalRows).toBe(2);
	});

	it('returns an empty layout for no items', () => {
		const layout = groupItemsByConnection([]);
		expect(layout.entries).toHaveLength(0);
		expect(layout.totalRows).toBe(0);
		expect(layout.groupCount).toBe(0);
	});
});

describe('computeVisibleRange', () => {
	it('computes an inclusive-ish visible range with overscan', () => {
		const { start, end } = computeVisibleRange(100, 0, 200, 32, 10);
		expect(start).toBe(0);
		expect(end).toBe(17); // ceil(200/32)=7 + 10
	});

	it('respects totalRows as an upper bound', () => {
		const { end } = computeVisibleRange(12, 100000, 800, 32, 5);
		expect(end).toBe(12);
	});

	it('advances start with scroll position', () => {
		const { start } = computeVisibleRange(100, 320, 200, 32, 0);
		expect(start).toBe(10); // 320/32 = 10
	});
});
