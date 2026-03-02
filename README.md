# S3 Bucket Workbench

A simple SvelteKit admin web app for browsing and managing objects in a single AWS S3 bucket.

## Features

- Folder-style prefix navigation with breadcrumbs
- Object listing with pagination (`Load more`)
- Multi-file uploads
- Create folder markers
- Delete files and recursive folder deletes
- Client-side key filter/search for current view

## Setup

1. Install dependencies:

```sh
npm install
```

2. Copy `.env.example` to `.env` and fill in your values:

```sh
cp .env.example .env
```

Required variables:

- `S3_BUCKET_NAME`
- `AWS_REGION` (defaults to `us-east-1` if omitted)
- `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (or rely on role-based/default credentials)

Optional variables:

- `AWS_SESSION_TOKEN`
- `S3_MAX_UPLOAD_MB` (default: `25`)
- `S3_LIST_MAX_KEYS` (default: `200`, max: `1000`)

## Run

```sh
npm run dev
```

Then open the shown local URL.

## Validation

```sh
npm run check
npm run build
```

## API Routes

- `GET /api/objects?prefix=&continuationToken=`: list current prefix (folders + files)
- `DELETE /api/objects`: delete a file or recursively delete a folder prefix
- `POST /api/upload`: upload one or many files (`multipart/form-data`)
- `POST /api/folder`: create a folder marker
