const { google } = require('googleapis');
const { Readable } = require('stream');
const path = require('path');
const fs = require('fs');

const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/spreadsheets'
];

let cachedAuth = null;
let sheetsClient = null;
let driveClient = null;

async function getAuth() {
  if (cachedAuth) return cachedAuth;
  
  const credentialsPath = path.join(__dirname, 'credentials.json');
  let auth;
  
  if (fs.existsSync(credentialsPath)) {
    auth = new google.auth.GoogleAuth({
      keyFile: credentialsPath,
      scopes: SCOPES,
    });
  } else {
    // Fallback to application default credentials if available
    auth = new google.auth.GoogleAuth({
      scopes: SCOPES,
    });
  }

  cachedAuth = await auth.getClient();
  return cachedAuth;
}

async function getDriveClient() {
  if (driveClient) return driveClient;
  const auth = await getAuth();
  driveClient = google.drive({ version: 'v3', auth });
  return driveClient;
}

async function getSheetsClient() {
  if (sheetsClient) return sheetsClient;
  const auth = await getAuth();
  sheetsClient = google.sheets({ version: 'v4', auth });
  return sheetsClient;
}

// Drive Functions
async function uploadFileToDrive(fileBuffer, fileName, mimeType, folderId) {
  const drive = await getDriveClient();
  
  const fileMetadata = {
    name: fileName,
  };
  if (folderId) {
    fileMetadata.parents = [folderId];
  }
  
  const media = {
    mimeType: mimeType,
    body: Readable.from(fileBuffer),
  };
  
  const res = await drive.files.create({
    resource: fileMetadata,
    media: media,
    fields: 'id',
    supportsAllDrives: true
  });
  
  return res.data.id;
}

async function deleteFileFromDrive(fileId) {
  const drive = await getDriveClient();
  try {
    await drive.files.delete({ fileId: fileId, supportsAllDrives: true });
  } catch (error) {
    console.error(`Failed to delete file ${fileId} from Drive:`, error.message);
  }
}

// Sheets Functions
async function syncDataToSheet(spreadsheetId, rangeName, headers, rowData) {
  if (!spreadsheetId) {
      console.warn("No GOOGLE_SHEET_ID provided, skipping sheet sync.");
      return;
  }
  const sheets = await getSheetsClient();
  const values = [headers, ...rowData];
  
  try {
    // First clear existing data in the range (Sheet!A:Z)
    await sheets.spreadsheets.values.clear({
      spreadsheetId,
      range: `${rangeName}!A:Z`,
    });
    
    // Then write new data
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${rangeName}!A1`,
      valueInputOption: 'USER_ENTERED',
      resource: {
        values,
      },
    });
  } catch (error) {
    console.error(`Error syncing data to sheet ${rangeName}:`, error.message);
  }
}

async function fetchFromSheet(spreadsheetId, rangeName) {
  if (!spreadsheetId) return null;
  const sheets = await getSheetsClient();
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${rangeName}!A:Z`,
    });
    return res.data.values;
  } catch (error) {
    console.error(`Error fetching data from sheet ${rangeName}:`, error.message);
    return null;
  }
}

async function verifyDriveConnection(folderId) {
  const drive = await getDriveClient();
  try {
    if (folderId) {
      await drive.files.get({ fileId: folderId, fields: 'id, name', supportsAllDrives: true });
      console.log(`Connected to Google Drive folder successfully.`);
    } else {
      console.log('Connected to Google Drive root (No specific folder ID provided).');
    }
  } catch (error) {
    console.error('Failed to access Google Drive folder (Make sure it is shared with the Service Account!):', error.message);
  }
}

module.exports = {
  uploadFileToDrive,
  deleteFileFromDrive,
  syncDataToSheet,
  fetchFromSheet,
  verifyDriveConnection
};
