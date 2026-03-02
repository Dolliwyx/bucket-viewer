import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { json, type RequestHandler } from '@sveltejs/kit';
import { ConfigError, InputError, getBucketName, getS3Client, sanitizeKey } from '$lib/server/s3';

const SIGNED_URL_TTL_SECONDS = 180;

function getErrorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	return 'Unexpected server error.';
}

export const GET: RequestHandler = async ({ url }) => {
	try {
		const keyParam = url.searchParams.get('key');
		if (!keyParam) {
			throw new InputError('Missing required query parameter: key');
		}

		const key = sanitizeKey(keyParam);
		const bucket = getBucketName();
		const s3 = getS3Client();

		const signedUrl = await getSignedUrl(
			s3,
			new GetObjectCommand({
				Bucket: bucket,
				Key: key
			}),
			{ expiresIn: SIGNED_URL_TTL_SECONDS }
		);

		return json({
			key,
			url: signedUrl,
			expiresIn: SIGNED_URL_TTL_SECONDS
		});
	} catch (error) {
		const status = error instanceof InputError ? 400 : error instanceof ConfigError ? 500 : 500;
		return json({ error: getErrorMessage(error) }, { status });
	}
};
