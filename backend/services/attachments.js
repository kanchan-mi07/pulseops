import { randomUUID } from 'node:crypto';
import { v2 as cloudinary } from 'cloudinary';
import { fail } from '../utils/http.js';

export const MAX_UPLOAD = 5 * 1024 * 1024;
const accepted = {
  pdf: { mime: 'application/pdf', valid: bytes => bytes.subarray(0, 5).toString() === '%PDF-' },
  png: { mime: 'image/png', valid: bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  jpg: { mime: 'image/jpeg', valid: bytes => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  jpeg: { mime: 'image/jpeg', valid: bytes => bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) },
  txt: { mime: 'text/plain', valid: isText },
  log: { mime: 'text/plain', valid: isText },
};

function isText(bytes) {
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(content);
  } catch {
    return false;
  }
}

export function validateUpload(file) {
  if (!file?.size) fail(400, 'FILE_REQUIRED', 'Choose a nonempty file.');
  if (file.size > MAX_UPLOAD) fail(413, 'FILE_TOO_LARGE', 'Attachments must be 5 MB or smaller.');
  const parts = file.originalname.split(/[\\/]/);
  const filename = parts.at(-1).replace(/[^a-zA-Z0-9._ -]/g, '_');
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase();
  const format = Object.hasOwn(accepted, extension) && accepted[extension];
  if (!format || !format.valid(file.buffer)) fail(415, 'UNSUPPORTED_FILE', 'Upload a PDF, PNG, JPEG, TXT, or LOG file with matching contents.');
  return { name: filename.slice(0, 160), extension, contentType: format.mime, size: file.size, buffer: file.buffer };
}

export function makeAttachmentStore(config) {
  const { CLOUDINARY_CLOUD_NAME: cloud_name, CLOUDINARY_API_KEY: api_key, CLOUDINARY_API_SECRET: api_secret } = config;
  if (!cloud_name || !api_key || !api_secret) return null;
  const options = { cloud_name, api_key, api_secret, type: 'authenticated', resource_type: 'raw' };
  return {
    async upload({ organizationId, incidentId, extension, buffer }) {
      const publicId = `pulseops/${organizationId}/${incidentId}/${randomUUID()}.${extension}`;
      await new Promise((resolve, reject) => {
        cloudinary.uploader.upload_stream({ ...options, public_id: publicId, overwrite: false, timeout: 15000 },
          (error, result) => error ? reject(error) : resolve(result)).end(buffer);
      });
      return publicId;
    },
    remove(storageId) {
      return cloudinary.uploader.destroy(storageId, options);
    },
    downloadUrl(storageId) {
      return cloudinary.utils.private_download_url(storageId, '', {
        ...options, attachment: true, expires_at: Math.floor(Date.now() / 1000) + 60,
      });
    },
  };
}
