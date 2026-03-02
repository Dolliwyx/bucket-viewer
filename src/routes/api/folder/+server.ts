import { PutObjectCommand } from '@aws-sdk/client-s3';
import { json, type RequestHandler } from '@sveltejs/kit';
import {
	ConfigError,
	InputError,
	getBucketName,
	getS3Client,
	sanitizeFolderName,
	sanitizeKey,
	sanitizePrefix
} from '$lib/server/s3';

function getErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return 'Unexpected server error.';
}

export const POST: RequestHandler = async ({ request }) => {
	try {
		const payload = (await request.json()) as {
			parentPrefix?: unknown;
			folderName?: unknown;
		};

		if (typeof payload.folderName !== 'string') {
			throw new InputError('Folder payload must include a string folderName.');
		}

		const parentPrefix = sanitizePrefix(
			typeof payload.parentPrefix === 'string' ? payload.parentPrefix : ''
		);
		const folderName = sanitizeFolderName(payload.folderName);
		const key = sanitizeKey(`${parentPrefix}${folderName}/`);

		await getS3Client().send(
			new PutObjectCommand({
				Bucket: getBucketName(),
				Key: key,
				Body: ''
			})
		);

		return json({ key });
	} catch (error) {
		const status = error instanceof InputError ? 400 : error instanceof ConfigError ? 500 : 500;
		return json({ error: getErrorMessage(error) }, { status });
	}
};
