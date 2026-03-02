import {
	DeleteObjectCommand,
	DeleteObjectsCommand,
	ListObjectsV2Command
} from '@aws-sdk/client-s3';
import { json, type RequestHandler } from '@sveltejs/kit';
import {
	ConfigError,
	InputError,
	getBucketName,
	getListMaxKeys,
	getS3Client,
	sanitizeKey,
	sanitizePrefix
} from '$lib/server/s3';

type FolderEntry = {
	key: string;
	name: string;
};

type FileEntry = {
	key: string;
	name: string;
	size: number;
	lastModified: string | null;
	isImage: boolean;
};

const DELETE_BATCH_LIMIT = 1000;
const IMAGE_EXTENSIONS = new Set([
	'jpg',
	'jpeg',
	'png',
	'gif',
	'webp',
	'svg',
	'bmp',
	'ico',
	'avif',
	'tif',
	'tiff',
	'heic',
	'heif'
]);

function getErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return 'Unexpected server error.';
}

function getDisplayName(key: string, prefix: string): string {
	const scopedKey = prefix && key.startsWith(prefix) ? key.slice(prefix.length) : key;
	const withoutTrailingSlash = scopedKey.endsWith('/') ? scopedKey.slice(0, -1) : scopedKey;
	const name = withoutTrailingSlash.split('/').filter(Boolean).at(-1);

	return name || withoutTrailingSlash;
}

function isImageKey(key: string): boolean {
	const extension = key.split('.').pop()?.toLowerCase();
	if (!extension) {
		return false;
	}

	return IMAGE_EXTENSIONS.has(extension);
}

function mergeFoldersFromContents(
	folderMap: Map<string, FolderEntry>,
	contents: Array<{ Key?: string }>,
	prefix: string
): void {
	for (const item of contents) {
		const key = item.Key;
		if (!key || key === prefix || !key.endsWith('/')) {
			continue;
		}

		folderMap.set(key, {
			key,
			name: getDisplayName(key, prefix)
		});
	}
}

async function deletePrefixObjects(prefix: string): Promise<number> {
	const bucket = getBucketName();
	const s3 = getS3Client();

	let continuationToken: string | undefined;
	let deletedCount = 0;

	while (true) {
		const listed = await s3.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				Prefix: prefix,
				ContinuationToken: continuationToken
			})
		);

		const keys =
			listed.Contents?.map((item) => item.Key).filter((itemKey): itemKey is string => Boolean(itemKey)) ?? [];

		if (keys.length > 0) {
			for (let offset = 0; offset < keys.length; offset += DELETE_BATCH_LIMIT) {
				const batch = keys.slice(offset, offset + DELETE_BATCH_LIMIT);

				await s3.send(
					new DeleteObjectsCommand({
						Bucket: bucket,
						Delete: {
							Objects: batch.map((key) => ({ Key: key }))
						}
					})
				);

				deletedCount += batch.length;
			}
		}

		if (!listed.IsTruncated || !listed.NextContinuationToken) {
			break;
		}

		continuationToken = listed.NextContinuationToken;
	}

	return deletedCount;
}

export const GET: RequestHandler = async ({ url }) => {
	try {
		const bucket = getBucketName();
		const s3 = getS3Client();

		const prefix = sanitizePrefix(url.searchParams.get('prefix'));
		const continuationToken = url.searchParams.get('continuationToken') || undefined;

		const listed = await s3.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				Prefix: prefix || undefined,
				Delimiter: '/',
				ContinuationToken: continuationToken,
				MaxKeys: getListMaxKeys()
			})
		);

		const folderMap = new Map<string, FolderEntry>();
		for (const commonPrefix of listed.CommonPrefixes ?? []) {
			const folderKey = commonPrefix.Prefix;
			if (!folderKey) {
				continue;
			}

			folderMap.set(folderKey, {
				key: folderKey,
				name: getDisplayName(folderKey, prefix)
			});
		}

		mergeFoldersFromContents(folderMap, listed.Contents ?? [], prefix);

		const files: FileEntry[] = [];
		for (const item of listed.Contents ?? []) {
			const key = item.Key;
			if (!key || key === prefix || key.endsWith('/')) {
				continue;
			}

			files.push({
				key,
				name: getDisplayName(key, prefix),
				size: item.Size ?? 0,
				lastModified: item.LastModified?.toISOString() ?? null,
				isImage: isImageKey(key)
			});
		}

		const folders = Array.from(folderMap.values()).sort((a, b) => a.name.localeCompare(b.name));
		files.sort((a, b) => a.name.localeCompare(b.name));

		return json({
			prefix,
			folders,
			files,
			isTruncated: Boolean(listed.IsTruncated),
			nextContinuationToken: listed.NextContinuationToken ?? null
		});
	} catch (error) {
		const status = error instanceof InputError ? 400 : error instanceof ConfigError ? 500 : 500;
		return json({ error: getErrorMessage(error) }, { status });
	}
};

export const DELETE: RequestHandler = async ({ request }) => {
	try {
		const rawPayload = (await request.json()) as {
			key?: unknown;
			recursive?: unknown;
		};

		if (typeof rawPayload.key !== 'string') {
			throw new InputError('Delete payload must include a string key.');
		}

		const key = sanitizeKey(rawPayload.key);
		const recursiveDelete = rawPayload.recursive === true || key.endsWith('/');

		if (recursiveDelete) {
			const prefix = key.endsWith('/') ? key : `${key}/`;
			const deletedCount = await deletePrefixObjects(prefix);
			return json({ deletedCount, key: prefix });
		}

		await getS3Client().send(
			new DeleteObjectCommand({
				Bucket: getBucketName(),
				Key: key
			})
		);

		return json({ deletedCount: 1, key });
	} catch (error) {
		const status = error instanceof InputError ? 400 : error instanceof ConfigError ? 500 : 500;
		return json({ error: getErrorMessage(error) }, { status });
	}
};
