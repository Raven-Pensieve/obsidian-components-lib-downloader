import { LL } from "@src/i18n/i18n";
import {
	FeishuAttachment,
	FeishuAttachmentGroup,
	FeishuBitableSearchResponse,
	FeishuFieldListResponse,
	FeishuLibraryCard,
	FeishuRecord,
	FeishuSearchFilter,
} from "@src/types/feishu";
import { FeishuLibraryPreset, getPresetConfig } from "@src/types/types";
import { FeishuApiError } from "./auth";
import { requestJson } from "./request";

function isBitableSearchResponse(
	data: FeishuBitableSearchResponse | { msg?: string; code?: number },
): data is FeishuBitableSearchResponse {
	return "code" in data && data.code === 0 && "data" in data;
}

function isFieldListResponse(
	data: FeishuFieldListResponse | { msg?: string; code?: number },
): data is FeishuFieldListResponse {
	return "code" in data && data.code === 0 && "data" in data;
}

interface SearchRecordsOptions {
	viewId?: string;
	filter?: FeishuSearchFilter;
	/** 每页大小,默认 500(接口上限) */
	pageSize?: number;
	/** 最多拉取的页数;不设则翻完所有页 */
	maxPages?: number;
}

/**
 * 分页搜索 records 的核心实现。
 * 始终带 automatic_fields=true,保证返回 created_time / last_modified_time
 * 元数据(delta 检测与增量刷新的时间水位都依赖它)。
 */
async function searchRecordsPaged(
	tenantAccessToken: string,
	appToken: string,
	tableId: string,
	options: SearchRecordsOptions = {},
): Promise<{ items: FeishuRecord[]; total: number }> {
	if (!tableId) {
		throw new FeishuApiError(LL.feishu.errors.missingTableId());
	}

	const pageSize = options.pageSize ?? 500;
	const items: FeishuRecord[] = [];
	let pageToken = "";
	let hasMore = true;
	let total = 0;
	let pages = 0;

	while (
		hasMore &&
		(options.maxPages === undefined || pages < options.maxPages)
	) {
		const searchUrl = new URL(
			`https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records/search`,
		);
		searchUrl.searchParams.set("page_size", String(pageSize));
		if (pageToken) {
			searchUrl.searchParams.set("page_token", pageToken);
		}

		const { status, data } = await requestJson<
			FeishuBitableSearchResponse | { msg?: string; code?: number }
		>({
			url: searchUrl.toString(),
			method: "POST",
			headers: {
				Authorization: `Bearer ${tenantAccessToken}`,
				"Content-Type": "application/json; charset=utf-8",
			},
			body: JSON.stringify({
				view_id: options.viewId || undefined,
				filter: options.filter,
				automatic_fields: true,
			}),
		});

		if (status < 200 || status >= 300 || !isBitableSearchResponse(data)) {
			console.error(
				"[components-lib-downloader] Failed to search records",
				{
					status,
					data,
					appToken,
					tableId,
					viewId: options.viewId,
					hasFilter: Boolean(options.filter),
				},
			);
			throw new FeishuApiError(
				LL.feishu.errors.failedSearchRecords({
					reason: ("msg" in data && data.msg) || `HTTP ${status}`,
				}),
				"code" in data ? data.code : status,
				data,
			);
		}

		items.push(...data.data.items);
		total = data.data.total;
		hasMore = data.data.has_more;
		pageToken = data.data.page_token ?? "";
		pages += 1;
	}

	return { items, total };
}

export async function searchAllRecords(
	tenantAccessToken: string,
	appToken: string,
	tableId: string,
	viewId?: string,
): Promise<FeishuRecord[]> {
	const { items } = await searchRecordsPaged(
		tenantAccessToken,
		appToken,
		tableId,
		{ viewId },
	);

	console.info("[components-lib-downloader] Fetched bitable records", {
		tableId,
		count: items.length,
	});
	return items;
}

/**
 * 只拉取「修改时间」字段晚于 sinceMs 的记录(增量刷新用)。
 * fieldName 必须是修改时间类型的字段,由 findModifiedTimeFieldName 发现。
 */
export async function searchRecordsModifiedAfter(
	tenantAccessToken: string,
	appToken: string,
	tableId: string,
	modifiedTimeFieldName: string,
	sinceMs: number,
): Promise<FeishuRecord[]> {
	const { items } = await searchRecordsPaged(
		tenantAccessToken,
		appToken,
		tableId,
		{
			filter: {
				conjunction: "and",
				conditions: [
					{
						field_name: modifiedTimeFieldName,
						operator: "isGreater",
						value: ["ExactDate", String(sinceMs)],
					},
				],
			},
		},
	);
	return items;
}

/**
 * 以 page_size=1 的最小代价探测表内记录总数(用于删除检测)。
 */
export async function fetchRecordTotal(
	tenantAccessToken: string,
	appToken: string,
	tableId: string,
): Promise<number> {
	const { total } = await searchRecordsPaged(
		tenantAccessToken,
		appToken,
		tableId,
		{ pageSize: 1, maxPages: 1 },
	);
	return total;
}

/**
 * 在表的字段元数据中查找「修改时间」类型字段(type 1002 / ui_type ModifiedTime)。
 * 该字段由多维表格自动维护,可作为增量过滤的可靠时间水位;找不到返回 null。
 */
export async function findModifiedTimeFieldName(
	tenantAccessToken: string,
	appToken: string,
	tableId: string,
): Promise<string | null> {
	let pageToken = "";
	let hasMore = true;

	while (hasMore) {
		const fieldsUrl = new URL(
			`https://open.feishu.cn/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/fields`,
		);
		fieldsUrl.searchParams.set("page_size", "100");
		if (pageToken) {
			fieldsUrl.searchParams.set("page_token", pageToken);
		}

		const { status, data } = await requestJson<
			FeishuFieldListResponse | { msg?: string; code?: number }
		>({
			url: fieldsUrl.toString(),
			method: "GET",
			headers: {
				Authorization: `Bearer ${tenantAccessToken}`,
				"Content-Type": "application/json; charset=utf-8",
			},
		});

		if (status < 200 || status >= 300 || !isFieldListResponse(data)) {
			// 仅在增量探测路径使用,调用方会捕获并回退全量拉取,无需 i18n 文案
			throw new FeishuApiError(
				`Failed to list bitable fields: ${("msg" in data && data.msg) || `HTTP ${status}`}`,
				"code" in data ? data.code : status,
				data,
			);
		}

		const hit = data.data.items.find(
			(field) => field.ui_type === "ModifiedTime" || field.type === 1002,
		);
		if (hit) {
			return hit.field_name;
		}

		hasMore = data.data.has_more;
		pageToken = data.data.page_token ?? "";
	}

	return null;
}

export function extractAttachmentGroups(
	record: FeishuRecord,
): FeishuAttachmentGroup[] {
	const groups: FeishuAttachmentGroup[] = [];

	for (const [fieldName, value] of Object.entries(record.fields ?? {})) {
		if (!Array.isArray(value) || value.length === 0) {
			continue;
		}

		const attachments = value.filter(
			isAttachmentLike,
		) as FeishuAttachment[];
		if (attachments.length > 0) {
			groups.push({ fieldName, attachments });
		}
	}

	return groups;
}

/**
 * 裁剪 records 为缓存/渲染所需的最小形态,降低内存占用与落盘体积:
 * - 顶层只保留 record_id / fields / created_time / last_modified_time
 *   (automatic_fields 带回的 created_by / last_modified_by 体积大且从不渲染);
 * - 附件对象只保留 FeishuAttachment 声明的字段;
 * - 其余字段值递归剔除 avatar_url(人员/群组对象里最重的部分,从不渲染)。
 * 除上述键外保持结构原样,extractTextValue 的取值行为不受影响。
 */
export function sanitizeRecordsForCache(
	records: FeishuRecord[],
): FeishuRecord[] {
	return records.map((record) => {
		const fields: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(record.fields ?? {})) {
			fields[key] = sanitizeFieldValue(value);
		}
		return {
			record_id: record.record_id,
			created_time: record.created_time,
			last_modified_time: record.last_modified_time,
			fields,
		};
	});
}

function sanitizeFieldValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeFieldValue(item));
	}

	if (!value || typeof value !== "object") {
		return value;
	}

	if (isAttachmentLike(value)) {
		return {
			file_token: value.file_token,
			name: value.name,
			type: value.type,
			size: value.size,
			url: value.url,
			tmp_url: value.tmp_url,
		} satisfies FeishuAttachment;
	}

	const result: Record<string, unknown> = {};
	for (const [key, nested] of Object.entries(
		value as Record<string, unknown>,
	)) {
		if (key === "avatar_url") {
			continue;
		}
		result[key] = sanitizeFieldValue(nested);
	}
	return result;
}

export function buildLibraryCards(
	preset: FeishuLibraryPreset,
	records: FeishuRecord[],
): FeishuLibraryCard[] {
	return records
		.map((record) => buildLibraryCard(preset, record))
		.filter((card) => card.attachmentGroups.length > 0);
}

function buildLibraryCard(
	preset: FeishuLibraryPreset,
	record: FeishuRecord,
): FeishuLibraryCard {
	const textFields = Object.entries(record.fields ?? {})
		.map(([key, value]) => ({ key, value: extractTextValue(value) }))
		.filter((field) => field.value.length > 0);

	const titleField = getTitleField(preset, textFields);
	const title =
		titleField?.value ||
		titleField?.key ||
		LL.record.fallbackTitle({ recordId: record.record_id });
	const description = textFields
		.filter((field) => field.key !== titleField?.key)
		.slice(0, 2)
		.map((field) => field.value)
		.join(" / ");

	return {
		libraryPreset: preset,
		recordId: record.record_id,
		title,
		description,
		// 保留全部文本字段:可见字段由 preset 的 visibleFieldKeys 决定,
		// 在这里截断会导致排序靠后的配置字段丢失
		textFields,
		attachmentGroups: extractAttachmentGroups(record),
	};
}

function getTitleField(
	preset: FeishuLibraryPreset,
	textFields: Array<{ key: string; value: string }>,
) {
	const preferredKeys = getPresetConfig(preset).titleFieldKeys ?? [];
	for (const key of preferredKeys) {
		const field = textFields.find((item) => item.key === key);
		if (field) {
			return field;
		}
	}

	return (
		textFields.find((field) =>
			/^(名称|名字|标题|title|name)$/i.test(field.key),
		) ||
		textFields.find((field) =>
			/(名称|名字|标题|title|name)/i.test(field.key),
		) ||
		textFields[0]
	);
}

function isAttachmentLike(value: unknown): value is FeishuAttachment {
	if (!value || typeof value !== "object") {
		return false;
	}

	const record = value as Record<string, unknown>;
	return (
		typeof record.file_token === "string" && typeof record.name === "string"
	);
}

function extractTextValue(value: unknown): string {
	if (typeof value === "string") {
		return value.trim();
	}

	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}

	if (Array.isArray(value)) {
		return value
			.map((item) => extractTextValue(item))
			.filter((item) => item.length > 0)
			.join(" ")
			.trim();
	}

	if (!value || typeof value !== "object") {
		return "";
	}

	if (isAttachmentLike(value)) {
		return "";
	}

	const record = value as Record<string, unknown>;
	const preferredKeys = [
		"text",
		"name",
		"title",
		"value",
		"content",
		"label",
	];

	for (const key of preferredKeys) {
		const text = extractTextValue(record[key]);
		if (text) {
			return text;
		}
	}

	for (const nestedValue of Object.values(record)) {
		const text = extractTextValue(nestedValue);
		if (text) {
			return text;
		}
	}

	return "";
}
