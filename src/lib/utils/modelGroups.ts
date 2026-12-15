import type { Model } from '$lib/stores';

/**
 * The shape the model selector consumes for each row. Mirrors the `items` prop of
 * `Selector.svelte`; extra keys are passed through untouched.
 */
export interface SelectorItem {
	label: string;
	value: string;
	model: Model;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	[key: string]: any;
}

export type GroupEntry =
	| { type: 'group'; key: string; name: string; count: number; flatIndex: number }
	| {
			type: 'item';
			item: SelectorItem;
			groupKey: string;
			groupName: string;
			flatIndex: number;
			itemIndex: number;
	  };

export interface ModelGroup {
	key: string;
	name: string;
	items: SelectorItem[];
}

export interface GroupLayout {
	/** Flat, ordered list of group headers and items, interleaved. */
	entries: GroupEntry[];
	/** itemFlatIndex[itemIndex] is the position of that item within `entries`. */
	itemFlatIndex: number[];
	/** Number of group headers in the layout. */
	groupCount: number;
	/** Total number of rows (headers + items), used for uniform-height scrolling. */
	totalRows: number;
}

export interface GroupOptions {
	/** Sort groups by name (locale-aware). Default true. */
	sort?: boolean;
	/**
	 * Suppress headers when every item belongs to a single group. Default true.
	 * Lets a one-connection setup render exactly like the previous flat list.
	 */
	hideSingleGroup?: boolean;
}

function modelRecord(model: Model): Record<string, unknown> {
	return model as unknown as Record<string, unknown>;
}

/**
 * A stable key that identifies the inference endpoint a model belongs to.
 * Order of preference:
 *   1. server-provided friendly `connection_name`
 *   2. the OpenAI endpoint (`source`/`base_url`) so distinct endpoints separate
 *   3. `provider`
 *   4. `connection_type` (local/external)
 *   5. origin (`owned_by`)
 */
export function getConnectionKey(model: Model): string {
	const m = modelRecord(model);
	const connectionName = typeof m.connection_name === 'string' ? m.connection_name.trim() : '';
	if (connectionName) return `name:${connectionName}`;
	const endpoint = (m.source as string | undefined) ?? (m.base_url as string | undefined);
	if (endpoint) return `endpoint:${endpoint}`;
	if (m.provider) return `provider:${m.provider}`;
	if (m.connection_type) return `conn:${m.connection_type}`;
	return `origin:${m.owned_by}`;
}

/** Human-friendly heading text for a model's group. */
export function getGroupName(model: Model): string {
	const m = modelRecord(model);
	return (
		typeof m.connection_name === 'string' && m.connection_name.trim()
			? m.connection_name.trim()
			: (m.source as string | undefined) ??
				(m.base_url as string | undefined) ??
				(m.provider as string | undefined) ??
				(m.connection_type as string | undefined) ??
				(m.owned_by as string | undefined) ??
				'Unknown'
	);
}

export function isGroupEntry(entry: GroupEntry): entry is Extract<GroupEntry, { type: 'group' }> {
	return entry.type === 'group';
}

/**
 * Group a flat list of selector items by their connection endpoint, returning a
 * flat, ordered layout of interleaved headers and items suitable for uniform-row
 * virtual scrolling.
 */
export function groupItemsByConnection(
	items: SelectorItem[],
	{ sort = true, hideSingleGroup = true }: GroupOptions = {}
): GroupLayout {
	const groups = new Map<string, ModelGroup>();
	// Preserve each item's position within the input `items` (which the selector
	// treats as the authoritative index for `selectedModelIdx`, ids, aria and nav).
	const originalIndex = new Map<SelectorItem, number>();

	items.forEach((item, idx) => {
		originalIndex.set(item, idx);
		const key = getConnectionKey(item.model);
		let group = groups.get(key);
		if (!group) {
			group = { key, name: getGroupName(item.model), items: [] };
			groups.set(key, group);
		}
		group.items.push(item);
	});

	const ordered = [...groups.values()];
	if (sort) {
		ordered.sort((a, b) => a.name.localeCompare(b.name));
	}
	// Collapse a single connection to a flat list (no header) so a one-connection
	// setup renders exactly like the previous flat model list.
	let hideSingleHeader = false;
	if (hideSingleGroup && ordered.length === 1) {
		hideSingleHeader = true;
	}

	const entries: GroupEntry[] = [];
	// item -> flat position, rebuilt in original order below.
	const flatByItem = new Map<SelectorItem, number>();

	for (const group of ordered) {
		if (!hideSingleHeader) {
			entries.push({
				type: 'group',
				key: group.key,
				name: group.name,
				count: group.items.length,
				flatIndex: entries.length
			});
		}

		for (const item of group.items) {
			const flatIndex = entries.length;
			entries.push({
				type: 'item',
				item,
				groupKey: group.key,
				groupName: group.name,
				flatIndex,
				itemIndex: originalIndex.get(item) ?? 0
			});
			flatByItem.set(item, flatIndex);
		}
	}

	// itemFlatIndex[originalIndex] is the flat position of that item, so the
	// selector can map `selectedModelIdx` (a filteredItems index) to its row.
	const itemFlatIndex = items.map((item) => flatByItem.get(item) ?? 0);

	return {
		entries,
		itemFlatIndex,
		groupCount: entries.filter(isGroupEntry).length,
		totalRows: entries.length
	};
}

/**
 * Compute the inclusive-visible range of row indices for a uniform-height list.
 * Mirrors the selector's previous fixed-height virtual scrolling.
 */
export function computeVisibleRange(
	totalRows: number,
	scrollTop: number,
	viewportHeight: number,
	rowHeight: number,
	overScan = 10
): { start: number; end: number } {
	const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overScan);
	const end = Math.min(totalRows, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overScan);
	return { start, end };
}

/** The flat-array index of the `itemIndex`-th item (0 when the layout is empty). */
export function itemFlatIndex(layout: GroupLayout, itemIndex: number): number {
	return layout.itemFlatIndex[Math.max(0, Math.min(itemIndex, layout.itemFlatIndex.length - 1))] ?? 0;
}
