<script lang="ts">
	import { onMount } from 'svelte';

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

	type ObjectsResponse = {
		prefix: string;
		folders: FolderEntry[];
		files: FileEntry[];
		isTruncated: boolean;
		nextContinuationToken: string | null;
	};

	type ApiError = {
		error?: string;
	};

	type Crumb = {
		label: string;
		prefix: string;
	};

	let prefix = $state('');
	let folders = $state<FolderEntry[]>([]);
	let files = $state<FileEntry[]>([]);
	let continuationToken = $state<string | null>(null);
	let isTruncated = $state(false);
	let search = $state('');

	let loading = $state(false);
	let loadingMore = $state(false);
	let uploading = $state(false);
	let creatingFolder = $state(false);
	let deletingKey = $state('');
	let openingKeys = $state<Record<string, boolean>>({});
	let thumbnailUrls = $state<Record<string, string>>({});
	let thumbnailLoading = $state<Record<string, boolean>>({});
	let thumbnailFailed = $state<Record<string, boolean>>({});
	let previewOpen = $state(false);
	let previewUrl = $state('');
	let previewName = $state('');
	let previewLoading = $state(false);
	let previewError = $state('');

	let errorMessage = $state('');
	let statusMessage = $state('');

	let folderName = $state('');
	let selectedFiles = $state<File[]>([]);
	let fileInput: HTMLInputElement | null = null;

	let searchTerm = $derived(search.trim().toLowerCase());
	let filteredFolders = $derived(
		searchTerm.length === 0
			? folders
			: folders.filter((item) => item.key.toLowerCase().includes(searchTerm))
	);
	let filteredFiles = $derived(
		searchTerm.length === 0 ? files : files.filter((item) => item.key.toLowerCase().includes(searchTerm))
	);
	let breadcrumbs = $derived(buildBreadcrumbs(prefix));

	onMount(async () => {
		await fetchObjects();
	});

	function buildBreadcrumbs(currentPrefix: string): Crumb[] {
		const crumbs: Crumb[] = [{ label: 'Bucket root', prefix: '' }];
		const segments = currentPrefix.split('/').filter(Boolean);

		let collected = '';
		for (const segment of segments) {
			collected += `${segment}/`;
			crumbs.push({
				label: segment,
				prefix: collected
			});
		}

		return crumbs;
	}

	function mergeByKey<T extends { key: string }>(currentItems: T[], incomingItems: T[]): T[] {
		const keyed = new Map(currentItems.map((item) => [item.key, item]));
		for (const item of incomingItems) {
			keyed.set(item.key, item);
		}

		return Array.from(keyed.values());
	}

	function sortByName<T extends { name: string }>(items: T[]): T[] {
		return [...items].sort((a, b) => a.name.localeCompare(b.name));
	}

	function prunePerFileState(fileEntries: FileEntry[]): void {
		const keep = new Set(fileEntries.map((item) => item.key));

		thumbnailUrls = Object.fromEntries(Object.entries(thumbnailUrls).filter(([key]) => keep.has(key)));
		thumbnailLoading = Object.fromEntries(
			Object.entries(thumbnailLoading).filter(([key]) => keep.has(key))
		);
		thumbnailFailed = Object.fromEntries(Object.entries(thumbnailFailed).filter(([key]) => keep.has(key)));
		openingKeys = Object.fromEntries(Object.entries(openingKeys).filter(([key]) => keep.has(key)));
	}

	async function requestObjectUrl(key: string): Promise<string> {
		const params = new URLSearchParams({ key });
		const response = await fetch(`/api/object-url?${params.toString()}`);
		const payload = (await response.json()) as { url?: string; error?: string };

		if (!response.ok || !payload.url) {
			throw new Error(payload.error || 'Failed to generate object URL.');
		}

		return payload.url;
	}

	async function loadThumbnail(file: FileEntry): Promise<void> {
		if (!file.isImage || thumbnailUrls[file.key] || thumbnailLoading[file.key]) {
			return;
		}

		thumbnailLoading = { ...thumbnailLoading, [file.key]: true };
		thumbnailFailed = { ...thumbnailFailed, [file.key]: false };

		try {
			const signedUrl = await requestObjectUrl(file.key);
			thumbnailUrls = { ...thumbnailUrls, [file.key]: signedUrl };
		} catch {
			thumbnailFailed = { ...thumbnailFailed, [file.key]: true };
		} finally {
			thumbnailLoading = { ...thumbnailLoading, [file.key]: false };
		}
	}

	function primeThumbnails(fileEntries: FileEntry[]): void {
		for (const file of fileEntries) {
			if (file.isImage) {
				void loadThumbnail(file);
			}
		}
	}

	function markThumbnailFailed(fileKey: string): void {
		thumbnailUrls = Object.fromEntries(Object.entries(thumbnailUrls).filter(([key]) => key !== fileKey));
		thumbnailFailed = { ...thumbnailFailed, [fileKey]: true };
	}

	function openImagePreview(file: FileEntry, signedUrl: string): void {
		previewName = file.name;
		previewUrl = signedUrl;
		previewError = '';
		previewLoading = true;
		previewOpen = true;
	}

	function closeImagePreview(): void {
		previewOpen = false;
		previewUrl = '';
		previewName = '';
		previewError = '';
		previewLoading = false;
	}

	function handlePreviewLoaded(): void {
		previewLoading = false;
	}

	function handlePreviewFailed(): void {
		previewLoading = false;
		previewError = 'Failed to preview this image.';
	}

	function handleWindowKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && previewOpen) {
			closeImagePreview();
		}
	}

	function handlePreviewOverlayClick(event: MouseEvent): void {
		if (event.target === event.currentTarget) {
			closeImagePreview();
		}
	}

	function downloadFile(signedUrl: string, fileName: string): void {
		const anchor = document.createElement('a');
		anchor.href = signedUrl;
		anchor.download = fileName;
		anchor.rel = 'noopener';
		anchor.style.display = 'none';
		document.body.append(anchor);
		anchor.click();
		anchor.remove();
	}

	async function fetchObjects(options: { append?: boolean } = {}): Promise<void> {
		const append = options.append ?? false;
		if (append && !continuationToken) {
			return;
		}

		errorMessage = '';
		statusMessage = '';
		append ? (loadingMore = true) : (loading = true);

		try {
			const params = new URLSearchParams();
			if (prefix) {
				params.set('prefix', prefix);
			}

			if (append && continuationToken) {
				params.set('continuationToken', continuationToken);
			}

			const response = await fetch(`/api/objects?${params.toString()}`);
			const payload = (await response.json()) as ObjectsResponse | ApiError;

			if (!response.ok) {
				const apiError = payload as ApiError;
				throw new Error(apiError.error || 'Failed to list bucket objects.');
			}

			const typedPayload = payload as ObjectsResponse;
			prefix = typedPayload.prefix;
			isTruncated = typedPayload.isTruncated;
			continuationToken = typedPayload.nextContinuationToken;

			if (append) {
				folders = sortByName(mergeByKey(folders, typedPayload.folders));
				files = sortByName(mergeByKey(files, typedPayload.files));
			} else {
				folders = sortByName(typedPayload.folders);
				files = sortByName(typedPayload.files);
			}

			prunePerFileState(files);
			primeThumbnails(files);
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to list bucket objects.';
		} finally {
			loading = false;
			loadingMore = false;
		}
	}

	async function navigateTo(nextPrefix: string): Promise<void> {
		prefix = nextPrefix;
		continuationToken = null;
		await fetchObjects();
	}

	function handleFileSelection(event: Event): void {
		const target = event.currentTarget as HTMLInputElement;
		selectedFiles = Array.from(target.files ?? []);
	}

	async function uploadFiles(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		errorMessage = '';
		statusMessage = '';

		if (selectedFiles.length === 0) {
			errorMessage = 'Select at least one file before uploading.';
			return;
		}

		uploading = true;
		try {
			const formData = new FormData();
			formData.append('prefix', prefix);

			for (const file of selectedFiles) {
				formData.append('files', file);
			}

			const response = await fetch('/api/upload', {
				method: 'POST',
				body: formData
			});

			const payload = (await response.json()) as { uploadedCount?: number; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Upload failed.');
			}

			const uploadedCount = payload.uploadedCount ?? selectedFiles.length;
			statusMessage = `Uploaded ${uploadedCount} file${uploadedCount === 1 ? '' : 's'} successfully.`;
			selectedFiles = [];

			if (fileInput) {
				fileInput.value = '';
			}

			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Upload failed.';
		} finally {
			uploading = false;
		}
	}

	async function createFolder(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		errorMessage = '';
		statusMessage = '';

		if (!folderName.trim()) {
			errorMessage = 'Folder name cannot be empty.';
			return;
		}

		creatingFolder = true;
		try {
			const response = await fetch('/api/folder', {
				method: 'POST',
				headers: {
					'content-type': 'application/json'
				},
				body: JSON.stringify({
					parentPrefix: prefix,
					folderName
				})
			});

			const payload = (await response.json()) as { key?: string; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Failed to create folder.');
			}

			folderName = '';
			statusMessage = `Created folder: ${payload.key || 'new folder'}`;
			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to create folder.';
		} finally {
			creatingFolder = false;
		}
	}

	async function deleteEntry(entryKey: string, isFolder: boolean): Promise<void> {
		errorMessage = '';
		statusMessage = '';

		const message = isFolder
			? `Delete "${entryKey}" and all nested objects?`
			: `Delete "${entryKey}"?`;

		if (!confirm(message)) {
			return;
		}

		deletingKey = entryKey;
		try {
			const response = await fetch('/api/objects', {
				method: 'DELETE',
				headers: {
					'content-type': 'application/json'
				},
				body: JSON.stringify({
					key: entryKey,
					recursive: isFolder
				})
			});

			const payload = (await response.json()) as { deletedCount?: number; error?: string };
			if (!response.ok) {
				throw new Error(payload.error || 'Delete failed.');
			}

			const deletedCount = payload.deletedCount ?? 1;
			statusMessage = `Deleted ${deletedCount} object${deletedCount === 1 ? '' : 's'}.`;
			continuationToken = null;
			await fetchObjects();
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Delete failed.';
		} finally {
			deletingKey = '';
		}
	}

	async function openFile(file: FileEntry): Promise<void> {
		errorMessage = '';
		statusMessage = '';
		openingKeys = { ...openingKeys, [file.key]: true };

		try {
			const signedUrl = await requestObjectUrl(file.key);
			if (file.isImage) {
				openImagePreview(file, signedUrl);
			} else {
				downloadFile(signedUrl, file.name);
				statusMessage = `Downloading ${file.name}...`;
			}
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : 'Failed to open file.';
		} finally {
			openingKeys = { ...openingKeys, [file.key]: false };
		}
	}

	function formatBytes(size: number): string {
		if (size < 1024) {
			return `${size} B`;
		}

		const units = ['KB', 'MB', 'GB', 'TB'];
		let value = size / 1024;
		let index = 0;

		while (value >= 1024 && index < units.length - 1) {
			value /= 1024;
			index += 1;
		}

		return `${value.toFixed(1)} ${units[index]}`;
	}

	function formatDate(value: string | null): string {
		if (!value) {
			return 'n/a';
		}

		return new Intl.DateTimeFormat(undefined, {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		}).format(new Date(value));
	}
</script>

<svelte:head>
	<title>S3 Bucket Workbench</title>
	<meta
		name="description"
		content="Simple SvelteKit app for browsing, filtering, uploading, and deleting AWS S3 objects."
	/>
	<link rel="preconnect" href="https://fonts.googleapis.com" />
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
	<link
		href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
		rel="stylesheet"
	/>
</svelte:head>

<svelte:window onkeydown={handleWindowKeydown} />

<main class="app-shell">
	<header class="topbar">
		<div class="title-block">
			<h1>Bucket workbench</h1>
			<p>Browse, upload, preview, and delete objects.</p>
		</div>
		<div class="topbar-actions">
			<button type="button" class="secondary-button" onclick={() => fetchObjects()} disabled={loading || loadingMore}>
				{loading || loadingMore ? 'Refreshing...' : 'Refresh'}
			</button>
		</div>
	</header>

	<div class="workspace">
		<aside class="sidebar">
			<section class="panel">
				<h2>Location</h2>
				<div class="location-value">{prefix || '/'}</div>
				<nav class="breadcrumbs" aria-label="Bucket breadcrumb">
					{#each breadcrumbs as crumb, index}
						<button
							type="button"
							class="breadcrumb"
							onclick={() => navigateTo(crumb.prefix)}
							disabled={loading || index === breadcrumbs.length - 1}
						>
							{crumb.label}
						</button>
					{/each}
				</nav>
			</section>

			<section class="panel">
				<h2>Upload files</h2>
				<form class="stack" onsubmit={uploadFiles}>
					<label class="field">
						<span>Files</span>
						<input type="file" multiple bind:this={fileInput} onchange={handleFileSelection} />
					</label>

					{#if selectedFiles.length > 0}
						<p class="supporting-text">
							{selectedFiles.length} selected: {selectedFiles.slice(0, 3).map((file) => file.name).join(', ')}{selectedFiles.length > 3
								? ', ...'
								: ''}
						</p>
					{/if}

					<button type="submit" disabled={uploading || selectedFiles.length === 0}>
						{uploading ? 'Uploading...' : 'Upload files'}
					</button>
				</form>
			</section>

			<section class="panel">
				<h2>Create folder</h2>
				<form class="stack" onsubmit={createFolder}>
					<label class="field">
						<span>Folder name</span>
						<input
							type="text"
							placeholder="media/2026"
							bind:value={folderName}
							disabled={creatingFolder}
						/>
					</label>

					<button type="submit" disabled={creatingFolder || !folderName.trim()}>
						{creatingFolder ? 'Creating...' : 'Create folder'}
					</button>
				</form>
			</section>
		</aside>

		<section class="content panel">
			<div class="content-header">
				<div>
					<h2>Objects</h2>
					<p>{folders.length + files.length} item{folders.length + files.length === 1 ? '' : 's'} loaded</p>
				</div>

				<label class="field search-field">
					<span>Filter keys</span>
					<input type="search" bind:value={search} placeholder="Search by object key" />
				</label>
			</div>

			{#if errorMessage}
				<p class="alert error">{errorMessage}</p>
			{/if}

			{#if statusMessage}
				<p class="alert ok">{statusMessage}</p>
			{/if}

			{#if loading}
				<p class="empty-state">Loading bucket contents...</p>
			{:else if filteredFolders.length === 0 && filteredFiles.length === 0}
				<p class="empty-state">No objects match this view.</p>
			{:else}
				<div class="table">
					<div class="table-head" aria-hidden="true">
						<span>Name</span>
						<span>Type</span>
						<span>Size</span>
						<span>Modified</span>
						<span>Actions</span>
					</div>

					<ul class="entries">
						{#each filteredFolders as folder}
							<li class="entry">
								<button type="button" class="entry-main" onclick={() => navigateTo(folder.key)}>
									<div class="name-cell">
										<span class="entry-mark folder-mark" aria-hidden="true">/</span>
										<span class="name" title={folder.key}>{folder.name}/</span>
									</div>
									<span class="meta">Folder</span>
									<span class="meta">-</span>
									<span class="meta">-</span>
								</button>
								<div class="entry-actions">
									<button
										type="button"
										class="danger-button small-button"
										onclick={() => deleteEntry(folder.key, true)}
										disabled={deletingKey === folder.key}
									>
										{deletingKey === folder.key ? 'Deleting...' : 'Delete'}
									</button>
								</div>
							</li>
						{/each}

						{#each filteredFiles as file}
							<li class="entry">
								<button type="button" class="entry-main" onclick={() => openFile(file)}>
									<div class="name-cell">
										<div class="entry-mark" aria-label={file.isImage ? 'Image thumbnail' : 'File thumbnail'}>
											{#if file.isImage}
												{#if thumbnailUrls[file.key] && !thumbnailFailed[file.key]}
													<img
														src={thumbnailUrls[file.key]}
														alt={`Thumbnail for ${file.name}`}
														loading="lazy"
														onerror={() => markThumbnailFailed(file.key)}
													/>
												{:else if thumbnailLoading[file.key]}
													<span class="thumb-label">...</span>
												{:else}
													<span class="thumb-label">IMG</span>
												{/if}
											{:else}
												<span class="thumb-label">FILE</span>
											{/if}
										</div>
										<span class="name" title={file.key}>{file.name}</span>
									</div>
									<span class="meta">{file.isImage ? 'Image' : 'File'}</span>
									<span class="meta">{formatBytes(file.size)}</span>
									<span class="meta">{formatDate(file.lastModified)}</span>
								</button>
								<div class="entry-actions">
									<button
										type="button"
										class="secondary-button small-button"
										onclick={() => openFile(file)}
										disabled={openingKeys[file.key] || deletingKey === file.key}
									>
										{openingKeys[file.key] ? 'Opening...' : 'Open'}
									</button>
									<button
										type="button"
										class="danger-button small-button"
										onclick={() => deleteEntry(file.key, false)}
										disabled={deletingKey === file.key}
									>
										{deletingKey === file.key ? 'Deleting...' : 'Delete'}
									</button>
								</div>
							</li>
						{/each}
					</ul>
				</div>
			{/if}

			{#if isTruncated}
				<div class="footer-actions">
					<button type="button" class="secondary-button" onclick={() => fetchObjects({ append: true })} disabled={loadingMore}>
						{loadingMore ? 'Loading more...' : 'Load more'}
					</button>
				</div>
			{/if}
		</section>
	</div>
</main>

{#if previewOpen}
	<div class="dialog-backdrop" role="presentation" onclick={handlePreviewOverlayClick}>
		<div class="dialog" role="dialog" aria-modal="true" aria-label={`Preview: ${previewName}`}>
			<div class="preview-header">
				<p class="preview-title" title={previewName}>{previewName}</p>
				<button type="button" class="secondary-button small-button" onclick={closeImagePreview}>Close</button>
			</div>
			<div class="preview-body">
				{#if previewUrl}
					<img
						src={previewUrl}
						alt={`Preview of ${previewName}`}
						onload={handlePreviewLoaded}
						onerror={handlePreviewFailed}
					/>
				{/if}
				{#if previewLoading}
					<p class="preview-state">Loading preview...</p>
				{/if}
				{#if previewError}
					<p class="preview-state error">{previewError}</p>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	:global(body) {
		margin: 0;
		background: #f3f4f6;
		font-family: 'IBM Plex Sans', sans-serif;
		color: #16181d;
	}

	:global(*) {
		box-sizing: border-box;
	}

	.app-shell {
		--surface: #ffffff;
		--surface-muted: #f8f8f9;
		--border: #d9dde3;
		--border-strong: #c3c8d0;
		--text-subtle: #4f5663;
		--text-muted: #6b7280;
		--accent: #1f5ca8;
		--danger: #a33434;
		max-width: 1320px;
		margin: 0 auto;
		padding: 24px;
	}

	.topbar {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 16px;
	}

	.title-block h1 {
		margin: 0;
		font-size: 1.625rem;
		line-height: 1.15;
		font-weight: 600;
	}

	.title-block p {
		margin: 0;
		color: var(--text-subtle);
	}

	.topbar-actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}

	.workspace {
		display: grid;
		grid-template-columns: 280px minmax(0, 1fr);
		gap: 16px;
		align-items: start;
	}

	.sidebar {
		display: grid;
		gap: 12px;
	}

	.panel {
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: 10px;
		padding: 16px;
	}

	h2 {
		margin: 0;
		font-size: 1rem;
		font-weight: 600;
	}

	p {
		margin: 0;
		color: var(--text-subtle);
	}

	.location-value {
		margin-top: 12px;
		padding: 10px 12px;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--surface-muted);
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.875rem;
		word-break: break-all;
	}

	.breadcrumbs {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 12px;
	}

	.breadcrumb {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--accent);
		font-size: 0.875rem;
		cursor: pointer;
	}

	.breadcrumb::after {
		content: '/';
		margin-left: 6px;
		color: var(--text-muted);
	}

	.breadcrumb:last-child::after {
		content: '';
		margin: 0;
	}

	.breadcrumb:disabled {
		color: #111827;
		cursor: pointer;
		opacity: 1;
	}

	.stack {
		display: grid;
		gap: 12px;
		margin-top: 12px;
	}

	.field {
		display: grid;
		gap: 6px;
		font-size: 0.875rem;
		color: #30343b;
	}

	.supporting-text {
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	input[type='search'],
	input[type='text'] {
		width: 100%;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		padding: 10px 12px;
		font: inherit;
		outline: none;
		background: #fff;
	}

	input:focus {
		border-color: var(--accent);
		box-shadow: 0 0 0 3px rgb(31 92 168 / 0.14);
	}

	input[type='file'] {
		width: 100%;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		padding: 6px;
		background: #fff;
		font: inherit;
		color: var(--text-subtle);
	}

	input[type='file']::file-selector-button {
		margin-right: 10px;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		background: #fff;
		color: #1f2937;
		padding: 8px 10px;
		font: inherit;
		cursor: pointer;
		transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
	}

	input[type='file']::file-selector-button:hover {
		background: #f6f7f9;
		border-color: #b5bcc6;
	}

	button {
		font: inherit;
		border: 1px solid #1d4f8b;
		background: #1f5ca8;
		color: #fff;
		padding: 10px 14px;
		border-radius: 8px;
		cursor: pointer;
		transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
	}

	button:hover:not(:disabled) {
		background: #184d8e;
		border-color: #184d8e;
	}

	button:disabled {
		opacity: 0.55;
		cursor: default;
	}

	.secondary-button {
		background: #fff;
		color: #1f2937;
		border-color: var(--border-strong);
	}

	.secondary-button:hover:not(:disabled) {
		background: #f6f7f9;
		border-color: #b5bcc6;
	}

	.danger-button {
		background: #fff;
		color: var(--danger);
		border-color: #d6b2b2;
	}

	.danger-button:hover:not(:disabled) {
		background: #fff4f4;
		border-color: #c99292;
	}

	.small-button {
		padding: 8px 10px;
		font-size: 0.875rem;
	}

	.content {
		min-width: 0;
	}

	.content-header {
		display: flex;
		justify-content: space-between;
		align-items: end;
		gap: 16px;
		margin-bottom: 16px;
	}

	.search-field {
		max-width: 320px;
		width: 100%;
	}

	.alert {
		padding: 10px 12px;
		border-radius: 8px;
		font-size: 0.875rem;
		margin-bottom: 12px;
	}

	.alert.error {
		background: #fff5f5;
		color: #7f1d1d;
		border: 1px solid #e8c2c2;
	}

	.alert.ok {
		background: #f1f8f4;
		color: #1f5a3d;
		border: 1px solid #c9ddcf;
	}

	.table {
		border: 1px solid var(--border);
		border-radius: 10px;
		overflow: hidden;
		background: #fff;
	}

	.table-head {
		display: grid;
		grid-template-columns: minmax(0, 1.8fr) 100px 110px 180px 150px;
		gap: 12px;
		padding: 12px 16px;
		border-bottom: 1px solid var(--border);
		background: var(--surface-muted);
		font-size: 0.8125rem;
		font-weight: 500;
		color: var(--text-muted);
	}

	.entries {
		list-style: none;
		padding: 0;
		margin: 0;
	}

	.entry {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 12px;
		align-items: center;
		padding: 0 16px;
		min-height: 64px;
		border-bottom: 1px solid var(--border);
	}

	.entry:last-child {
		border-bottom: 0;
	}

	.entry-main {
		display: grid;
		grid-template-columns: minmax(0, 1.8fr) 100px 110px 180px;
		gap: 12px;
		align-items: center;
		width: 100%;
		min-width: 0;
		border: 0;
		padding: 0;
		background: transparent;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.entry-main:hover:not(:disabled) {
		background: transparent;
	}

	.entry-main:focus-visible {
		outline: 2px solid #6a96df;
		outline-offset: 2px;
	}

	.name-cell {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
	}

	.entry-mark {
		width: 36px;
		height: 36px;
		border-radius: 8px;
		border: 1px solid var(--border);
		background: var(--surface-muted);
		display: grid;
		place-items: center;
		overflow: hidden;
	}

	.entry-mark img {
		width: 100%;
		height: 100%;
		display: block;
		object-fit: cover;
	}

	.folder-mark {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.875rem;
		font-weight: 600;
		color: #394150;
	}

	.thumb-label {
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.6875rem;
		color: #4b5563;
		text-transform: uppercase;
		text-align: center;
	}

	.name {
		font-weight: 500;
		color: #111827;
		text-align: left;
		background: transparent;
		border: 0;
		padding: 0;
		cursor: inherit;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.meta {
		font-size: 0.875rem;
		color: var(--text-subtle);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.entry-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.empty-state {
		padding: 24px 16px;
		border: 1px dashed var(--border-strong);
		border-radius: 10px;
		background: var(--surface-muted);
	}

	.footer-actions {
		margin-top: 16px;
		display: flex;
		justify-content: flex-start;
	}

	.dialog-backdrop {
		position: fixed;
		inset: 0;
		background: rgb(17 24 39 / 0.52);
		display: grid;
		place-items: center;
		padding: 16px;
		z-index: 40;
	}

	.dialog {
		width: min(100%, 960px);
		max-height: calc(100vh - 32px);
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		background: #fff;
		border: 1px solid var(--border);
		border-radius: 10px;
		overflow: hidden;
		box-shadow: 0 10px 30px rgb(15 23 42 / 0.16);
	}

	.preview-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 12px 16px;
		background: var(--surface-muted);
		border-bottom: 1px solid var(--border);
	}

	.preview-title {
		margin: 0;
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.8125rem;
		color: #374151;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.preview-body {
		position: relative;
		min-height: 240px;
		background: #f7f7f8;
		display: grid;
		place-items: center;
		padding: 12px;
	}

	.preview-body img {
		max-width: 100%;
		max-height: calc(100vh - 10rem);
		display: block;
		object-fit: contain;
	}

	.preview-state {
		position: absolute;
		left: 50%;
		top: 50%;
		transform: translate(-50%, -50%);
		margin: 0;
		padding: 8px 10px;
		border-radius: 8px;
		font-family: 'IBM Plex Mono', monospace;
		font-size: 0.75rem;
		background: #fff;
		border: 1px solid var(--border);
		color: #374151;
	}

	.preview-state.error {
		background: #fff5f5;
		border-color: #e8c2c2;
		color: #7f1d1d;
	}

	@media (max-width: 880px) {
		.app-shell {
			padding: 16px;
		}

		.topbar {
			flex-direction: column;
			align-items: stretch;
		}

		.workspace {
			grid-template-columns: 1fr;
		}

		.content-header {
			flex-direction: column;
			align-items: stretch;
		}

		.search-field {
			max-width: none;
		}

		.table-head {
			display: none;
		}

		.entry {
			grid-template-columns: 1fr;
			padding: 12px 16px;
			align-items: stretch;
		}

		.entry-main {
			grid-template-columns: 1fr;
			gap: 8px;
			align-items: start;
		}

		.name-cell {
			align-items: flex-start;
		}

		.entry-main .meta {
			padding-left: 48px;
		}

		.entry-actions {
			justify-content: flex-start;
			padding-left: 48px;
		}
	}
</style>
