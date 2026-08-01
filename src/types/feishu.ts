import { FeishuLibraryPreset } from "./types";

export interface FeishuRuntimeToken {
	token: string;
	expiresAt: number;
}

export interface FeishuTenantTokenResponse {
	code: number;
	msg: string;
	expire: number;
	tenant_access_token: string;
}

export interface FeishuNodeResponse {
	code: number;
	msg: string;
	data: {
		node: {
			obj_type: string;
			obj_token: string;
		};
	};
}

export interface FeishuAttachment {
	file_token: string;
	name: string;
	type?: string;
	size?: number;
	url?: string;
	tmp_url?: string;
}

export interface FeishuRecord {
	record_id: string;
	fields: Record<string, unknown>;
	created_time?: number;
	last_modified_time?: number;
}

export interface FeishuBitableSearchResponse {
	code: number;
	msg: string;
	data: {
		has_more: boolean;
		page_token: string;
		total: number;
		items: FeishuRecord[];
	};
}

export interface FeishuSearchFilterCondition {
	field_name: string;
	operator: string;
	value?: string[];
}

export interface FeishuSearchFilter {
	conjunction: "and" | "or";
	conditions: FeishuSearchFilterCondition[];
}

export interface FeishuFieldMeta {
	field_id: string;
	field_name: string;
	/** 字段类型编号,1001 创建时间 / 1002 修改时间 */
	type: number;
	ui_type?: string;
	is_primary?: boolean;
}

export interface FeishuFieldListResponse {
	code: number;
	msg: string;
	data: {
		has_more: boolean;
		page_token?: string;
		total: number;
		items: FeishuFieldMeta[];
	};
}

export interface FeishuResolvedTarget {
	nodeToken: string;
	appToken: string;
	tableId: string;
	viewId: string;
}

export interface FeishuAttachmentGroup {
	fieldName: string;
	attachments: FeishuAttachment[];
}

export interface FeishuLibraryCard {
	libraryPreset: FeishuLibraryPreset;
	recordId: string;
	title: string;
	description: string;
	textFields: Array<{ key: string; value: string }>;
	attachmentGroups: FeishuAttachmentGroup[];
}
