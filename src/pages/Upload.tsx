import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import '../styles/Upload.css';

interface UploadProgressEvent {
  filename: string;
  bytesSent: number;
  totalBytes: number;
  percent: number;
}

interface UploadResult {
  cid: string;
  name: string;
  sizeBytes: number;
}

interface UploadedFile {
  name: string;
  cid: string;
  sizeBytes: number;
  justCopied: boolean;
}

const STORAGE_KEY = 'archivist_upload_history';

function loadHistory(): UploadedFile[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as Omit<UploadedFile, 'justCopied'>[]).map(f => ({ ...f, justCopied: false }));
  } catch {
    return [];
  }
}

function saveHistory(files: UploadedFile[]) {
  try {
    const data = files.map(({ justCopied: _, ...f }) => f);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // quota exceeded or private mode — ignore
  }
}

function Upload() {
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState<UploadProgressEvent | null>(null);
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>(loadHistory);
  const [error, setError] = useState<string | null>(null);
  const [nodeConnected, setNodeConnected] = useState(false);
  const dragCounter = useRef(0);

  useEffect(() => {
    const check = async () => {
      try {
        const connected = await invoke<boolean>('check_node_connection');
        setNodeConnected(connected);
      } catch {
        setNodeConnected(false);
      }
    };
    check();
    const interval = setInterval(check, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const unlisten = listen<UploadProgressEvent>('upload-progress', (event) => {
      setProgress(event.payload);
    });
    return () => { unlisten.then(fn => fn()); };
  }, []);

  const addResult = useCallback((result: UploadResult) => {
    setUploadedFiles(prev => {
      const updated = [
        { name: result.name, cid: result.cid, sizeBytes: result.sizeBytes, justCopied: false },
        ...prev,
      ];
      saveHistory(updated);
      return updated;
    });
  }, []);

  // Upload files selected via the OS file dialog (have real paths)
  const uploadPaths = useCallback(async (paths: string[]) => {
    if (!nodeConnected) { setError('Node is not running. Start the node first.'); return; }
    setError(null);
    setUploading(true);
    for (const path of paths) {
      const filename = path.split(/[/\\]/).pop() || path;
      try {
        const result = await invoke<UploadResult>('upload_file', { path });
        addResult(result);
      } catch (e) {
        const msg = typeof e === 'string' ? e : (e instanceof Error ? e.message : 'Upload failed');
        setError(`Failed to upload ${filename}: ${msg}`);
      }
    }
    setUploading(false);
    setProgress(null);
  }, [nodeConnected, addResult]);

  // Upload files dropped onto the zone (no path available — send bytes to Rust)
  const uploadDroppedFiles = useCallback(async (files: File[]) => {
    if (!nodeConnected) { setError('Node is not running. Start the node first.'); return; }
    setError(null);
    setUploading(true);
    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const data = Array.from(new Uint8Array(buffer));
        const result = await invoke<UploadResult>('upload_file_bytes', { filename: file.name, data });
        addResult(result);
      } catch (e) {
        const msg = typeof e === 'string' ? e : (e instanceof Error ? e.message : 'Upload failed');
        setError(`Failed to upload ${file.name}: ${msg}`);
      }
    }
    setUploading(false);
    setProgress(null);
  }, [nodeConnected, addResult]);

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current++;
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current--;
    if (dragCounter.current === 0) setIsDragging(false);
  };

  const handleDragOver = (e: React.DragEvent) => { e.preventDefault(); };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    dragCounter.current = 0;
    const files = Array.from(e.dataTransfer.files).filter(f => f.size > 0);
    if (files.length > 0) await uploadDroppedFiles(files);
  };

  const handleBrowse = async () => {
    try {
      const selected = await open({ multiple: true, title: 'Select files to upload' });
      if (!selected) return;
      await uploadPaths(Array.isArray(selected) ? selected : [selected]);
    } catch (e) {
      const msg = typeof e === 'string' ? e : (e instanceof Error ? e.message : 'Failed to open file dialog');
      setError(msg);
    }
  };

  const copyCid = async (cid: string, index: number) => {
    try {
      await navigator.clipboard.writeText(cid);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cid;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setUploadedFiles(prev => {
      const updated = prev.map((f, i) => i === index ? { ...f, justCopied: true } : f);
      return updated;
    });
    setTimeout(() => {
      setUploadedFiles(prev => prev.map((f, i) => i === index ? { ...f, justCopied: false } : f));
    }, 2000);
  };

  const clearHistory = () => {
    setUploadedFiles([]);
    localStorage.removeItem(STORAGE_KEY);
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className="page upload-page">
      <div className="page-header">
        <h2>Upload</h2>
      </div>

      {!nodeConnected && (
        <div className="info-banner">Node is not running. Start the node to upload files.</div>
      )}
      {error && <div className="error-banner">{error}</div>}

      <div
        className={`upload-drop-zone${isDragging ? ' dragging' : ''}${!nodeConnected || uploading ? ' disabled' : ''}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onClick={nodeConnected && !uploading ? handleBrowse : undefined}
      >
        {uploading ? (
          <div className="upload-drop-state">
            {progress ? (
              <>
                <div className="upload-drop-filename">{progress.filename}</div>
                <div className="upload-drop-percent">{progress.percent}%</div>
                <div className="upload-bar">
                  <div className="upload-bar-fill" style={{ width: `${progress.percent}%` }} />
                </div>
                <div className="upload-drop-bytes">
                  {formatBytes(progress.bytesSent)} / {formatBytes(progress.totalBytes)}
                </div>
              </>
            ) : (
              <div className="upload-drop-label">Uploading...</div>
            )}
          </div>
        ) : isDragging ? (
          <div className="upload-drop-state">
            <div className="upload-drop-arrow">↓</div>
            <div className="upload-drop-label">Drop to upload</div>
          </div>
        ) : (
          <div className="upload-drop-state">
            <div className="upload-drop-arrow">↑</div>
            <div className="upload-drop-label">
              {nodeConnected ? 'Drop files here or click to browse' : 'Start the node to upload'}
            </div>
            <div className="upload-drop-hint">Stored on the P2P network · get a CID back</div>
          </div>
        )}
      </div>

      {uploadedFiles.length > 0 && (
        <div className="upload-results">
          <div className="upload-results-header">
            <span>Upload history</span>
            <button className="small" onClick={clearHistory}>Clear</button>
          </div>
          {uploadedFiles.map((file, i) => (
            <div key={`${file.cid}-${i}`} className="upload-result-row">
              <div className="upload-result-name" title={file.name}>{file.name}</div>
              <div className="upload-result-size">{formatBytes(file.sizeBytes)}</div>
              <code
                className="upload-result-cid"
                title={`Click to copy: ${file.cid}`}
                onClick={() => copyCid(file.cid, i)}
              >
                {file.cid}
              </code>
              <button
                className={`upload-copy-btn${file.justCopied ? ' copied' : ''}`}
                onClick={() => copyCid(file.cid, i)}
              >
                {file.justCopied ? 'Copied!' : 'Copy CID'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default Upload;
