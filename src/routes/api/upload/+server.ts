import { PutObjectCommand } from '@aws-sdk/client-s3';
import { json, type RequestHandler } from '@sveltejs/kit';
import {
	ConfigError,
	InputError,
	getBucketName,
	getS3Client,
	getUploadLimitBytes,
	sanitizePrefix,
	sanitizeUploadFileName
} from '$lib/server/s3';

const MAX_FILES_PER_UPLOAD = 25;

function getErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return 'Unexpected server error.';
}

function formatLimitMb(bytes: number): string {
	return `${Math.round(bytes / (1024 * 1024))}`;
}

export const POST: RequestHandler = async ({ request }) => {
	try {
		const formData = await request.formData();

		const prefixRaw = formData.get('prefix');
		const prefix = sanitizePrefix(typeof prefixRaw === 'string' ? prefixRaw : '');

		const files = formData.getAll('files').filter((entry): entry is File => entry instanceof File);
		if (files.length === 0) {
			throw new InputError('Select at least one file to upload.');
		}

		if (files.length > MAX_FILES_PER_UPLOAD) {
			throw new InputError(`Upload up to ${MAX_FILES_PER_UPLOAD} files at a time.`);
		}

		const maxUploadBytes = getUploadLimitBytes();
		const uploadedKeys: string[] = [];
		const s3 = getS3Client();
		const bucket = getBucketName();

		for (const file of files) {
			if (file.size > maxUploadBytes) {
				throw new InputError(
					`"${file.name}" is too large. Max allowed per file is ${formatLimitMb(maxUploadBytes)} MB.`
				);
			}

			const safeFileName = sanitizeUploadFileName(file.name);
			const key = `${prefix}${safeFileName}`;
			const body = new Uint8Array(await file.arrayBuffer());

			await s3.send(
				new PutObjectCommand({
					Bucket: bucket,
					Key: key,
					Body: body,
					ContentType: file.type || 'application/octet-stream'
				})
			);

			uploadedKeys.push(key);
		}

		return json({ uploadedCount: uploadedKeys.length, keys: uploadedKeys });
	} catch (error) {
		const status = error instanceof InputError ? 400 : error instanceof ConfigError ? 500 : 500;
		return json({ error: getErrorMessage(error) }, { status });
	}
};
