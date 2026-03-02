import { S3Client } from '@aws-sdk/client-s3';
import { env } from '$env/dynamic/private';

const DEFAULT_REGION = 'us-east-1';
const DEFAULT_MAX_UPLOAD_MB = 25;
const DEFAULT_LIST_MAX_KEYS = 200;
const MAX_S3_KEY_LENGTH = 1024;

export class InputError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'InputError';
	}
}

export class ConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ConfigError';
	}
}

let cachedClient: S3Client | null = null;

function parseInteger(
	value: string | undefined,
	fallback: number,
	minimum: number,
	maximum: number
): number {
	if (!value) {
		return fallback;
	}

	const parsed = Number(value);
	if (!Number.isInteger(parsed)) {
		return fallback;
	}

	if (parsed < minimum) {
		return minimum;
	}

	if (parsed > maximum) {
		return maximum;
	}

	return parsed;
}

function normalizeSlashes(value: string): string {
	return value.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function assertSafePath(path: string): void {
	if (path.includes('\0')) {
		throw new InputError('Path contains a null character.');
	}

	const segments = path.split('/').filter(Boolean);
	if (segments.some((segment) => segment === '.' || segment === '..')) {
		throw new InputError('Path cannot contain dot segments like . or ..');
	}

	if (path.length > MAX_S3_KEY_LENGTH) {
		throw new InputError('Path is too long for S3 object keys.');
	}
}

export function getBucketName(): string {
	const bucketName = env.S3_BUCKET_NAME?.trim();
	if (!bucketName) {
		throw new ConfigError('Missing S3_BUCKET_NAME. Set it in your environment.');
	}

	return bucketName;
}

export function getListMaxKeys(): number {
	return parseInteger(env.S3_LIST_MAX_KEYS, DEFAULT_LIST_MAX_KEYS, 1, 1000);
}

export function getUploadLimitBytes(): number {
	const maxUploadMb = parseInteger(env.S3_MAX_UPLOAD_MB, DEFAULT_MAX_UPLOAD_MB, 1, 1024);
	return maxUploadMb * 1024 * 1024;
}

export function getS3Client(): S3Client {
	if (cachedClient) {
		return cachedClient;
	}

	const region = env.AWS_REGION?.trim() || DEFAULT_REGION;
	const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
	const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
	const sessionToken = env.AWS_SESSION_TOKEN?.trim();

	if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
		throw new ConfigError('Set both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or neither.');
	}

	const credentials = accessKeyId && secretAccessKey
		? {
			accessKeyId,
			secretAccessKey,
			sessionToken
		}
		: undefined;

	cachedClient = new S3Client({
		region,
		credentials
	});

	return cachedClient;
}

export function sanitizePrefix(rawPrefix: string | null | undefined): string {
	if (!rawPrefix) {
		return '';
	}

	let prefix = normalizeSlashes(rawPrefix.trim()).replace(/^\/+/, '');

	if (!prefix) {
		return '';
	}

	if (!prefix.endsWith('/')) {
		prefix = `${prefix}/`;
	}

	assertSafePath(prefix);
	return prefix;
}

export function sanitizeKey(rawKey: string): string {
	const key = normalizeSlashes(rawKey.trim()).replace(/^\/+/, '');

	if (!key) {
		throw new InputError('Object key cannot be empty.');
	}

	assertSafePath(key);
	return key;
}

export function sanitizeFolderName(rawFolderName: string): string {
	const folderName = normalizeSlashes(rawFolderName.trim()).replace(/^\/+|\/+$/g, '');

	if (!folderName) {
		throw new InputError('Folder name is required.');
	}

	assertSafePath(folderName);
	return folderName;
}

export function sanitizeUploadFileName(rawFileName: string): string {
	const normalized = normalizeSlashes(rawFileName.trim());
	const fileName = normalized.split('/').filter(Boolean).pop() ?? '';

	if (!fileName) {
		throw new InputError('File name is missing.');
	}

	if (fileName === '.' || fileName === '..') {
		throw new InputError('File name cannot be . or ..');
	}

	if (fileName.length > 255) {
		throw new InputError('File name is too long.');
	}

	return fileName;
}
