const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { docxToHtml } = require('./converter');

const app = express();
const PORT = process.env.PORT || 5000;

const uploadDir = path.join(require('os').tmpdir(), 'docx_uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 32 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.docx')) {
      cb(new Error('仅支持 .docx 格式文件'));
      return;
    }
    cb(null, true);
  }
});

app.use(express.static(path.join(__dirname, 'templates')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'templates', 'index.html'));
});

app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '未上传文件' });
  }

  const filePath = req.file.path;
  try {
    const html = docxToHtml(filePath);
    fs.unlink(filePath, () => {});
    res.json({ html });
  } catch (err) {
    fs.unlink(filePath, () => {});
    res.status(500).json({ error: `转换失败: ${err.message}` });
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.message });
  }
  if (err) {
    return res.status(400).json({ error: err.message });
  }
  next();
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
