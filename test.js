async function check() {
  try {
    console.log("1. Requesting session...");
    const r1 = await fetch('http://localhost:3000/api/upload/request', { 
        method: 'POST', 
        headers: {'Content-Type': 'application/json'} 
    });
    const s1 = await r1.json();
    console.log("Session ID:", s1.sessionId);

    if (!s1.sessionId) {
        console.error("Failed to get session");
        return;
    }

    const formData = new FormData();
    formData.append('sessionId', s1.sessionId);
    const blob = new Blob(["Hello Google Drive!"], { type: 'text/plain' });
    formData.append('files', blob, 'test_upload.txt');
    
    console.log("2. Uploading file to Google Drive...");
    const r2 = await fetch('http://localhost:3000/api/upload/complete', { 
        method: 'POST', 
        body: formData 
    });
    const s2 = await r2.json();
    console.log("Upload response:", s2);
  } catch (err) {
    console.error("Test failed:", err);
  }
}

check();
