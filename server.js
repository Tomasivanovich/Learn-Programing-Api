const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());

// Configuración de MySQL
const dbConfig = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'learn_programming',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
};

const pool = mysql.createPool(dbConfig);

// Middleware de autenticación
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Token de acceso requerido' });
  }

  jwt.verify(token, process.env.JWT_SECRET || 'secreto_desarrollo', (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Token inválido' });
    }
    req.user = user;
    next();
  });
};

// Rutas de autenticación (corregidas)
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    const [existingUsers] = await pool.execute(
      'SELECT id FROM users WHERE email = ?',
      [email]
    );

    if (existingUsers.length > 0) {
      return res.status(400).json({ error: 'El usuario ya existe' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const [result] = await pool.execute(
      'INSERT INTO users (name, email, password) VALUES (?, ?, ?)',
      [name, email, hashedPassword]
    );

    const token = jwt.sign(
      { userId: result.insertId, email },
      process.env.JWT_SECRET || 'secreto_desarrollo',
      { expiresIn: '24h' }
    );

    res.status(201).json({
      message: 'Usuario registrado exitosamente',
      token,
      user: {
        id: result.insertId,
        name,
        email
      }
    });
  } catch (error) {
    console.error('Error en registro:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    const [users] = await pool.execute(
      'SELECT * FROM users WHERE email = ?',
      [email]
    );

    if (users.length === 0) {
      return res.status(400).json({ error: 'Credenciales inválidas' });
    }

    const user = users[0];
    const validPassword = await bcrypt.compare(password, user.password);
    
    if (!validPassword) {
      return res.status(400).json({ error: 'Credenciales inválidas' });
    }

    const token = jwt.sign(
      { userId: user.id, email: user.email },
      process.env.JWT_SECRET || 'secreto_desarrollo',
      { expiresIn: '24h' }
    );

    res.json({
      message: 'Login exitoso',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email
      }
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Rutas de lecciones
app.get('/api/lessons', authenticateToken, async (req, res) => {
  try {
    const [lessons] = await pool.execute(`
      SELECT l.*, 
             COUNT(DISTINCT ls.id) as total_sections,
             COALESCE(up.completed, 0) as completed
      FROM lessons l
      LEFT JOIN lesson_sections ls ON l.id = ls.lesson_id
      LEFT JOIN user_progress up ON l.id = up.lesson_id AND up.user_id = ?
      GROUP BY l.id
      ORDER BY l.order_index
    `, [req.user.userId]);

    for (let lesson of lessons) {
      const [sections] = await pool.execute(`
        SELECT * FROM lesson_sections 
        WHERE lesson_id = ? 
        ORDER BY section_order
      `, [lesson.id]);

      lesson.content = sections.map(section => ({
        title: section.title,
        text: section.content,
        codeExample: section.code_example,
        exercise: {
          description: section.exercise_description,
          initialCode: section.exercise_initial_code,
          hint: section.exercise_hint
        }
      }));
    }

    res.json(lessons);
  } catch (error) {
    console.error('Error obteniendo lecciones:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Rutas de progreso
app.get('/api/progress', authenticateToken, async (req, res) => {
  try {
    const [progress] = await pool.execute(
      'SELECT lesson_id, completed, completed_at FROM user_progress WHERE user_id = ?',
      [req.user.userId]
    );

    res.json(progress);
  } catch (error) {
    console.error('Error obteniendo progreso:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

app.post('/api/progress/:lessonId', authenticateToken, async (req, res) => {
  try {
    const { lessonId } = req.params;
    const { completed } = req.body;

    await pool.execute(`
      INSERT INTO user_progress (user_id, lesson_id, completed, completed_at) 
      VALUES (?, ?, ?, NOW()) 
      ON DUPLICATE KEY UPDATE 
      completed = VALUES(completed), 
      completed_at = NOW()
    `, [req.user.userId, lessonId, completed]);

    res.json({ message: 'Progreso actualizado exitosamente' });
  } catch (error) {
    console.error('Error actualizando progreso:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Inicializar base de datos
async function initializeDatabase() {
  try {
    const connection = await mysql.createConnection({
      host: dbConfig.host,
      user: dbConfig.user,
      password: dbConfig.password
    });

    await connection.execute(`CREATE DATABASE IF NOT EXISTS ${dbConfig.database}`);
    await connection.execute(`USE ${dbConfig.database}`);

    // Crear tablas (igual que antes)
    await connection.execute(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )
    `);

    await connection.execute(`
      CREATE TABLE IF NOT EXISTS lessons (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        description TEXT,
        difficulty ENUM('fácil', 'medio', 'difícil') NOT NULL,
        order_index INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await connection.execute(`
      CREATE TABLE IF NOT EXISTS lesson_sections (
        id INT AUTO_INCREMENT PRIMARY KEY,
        lesson_id INT NOT NULL,
        section_order INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        content TEXT NOT NULL,
        code_example TEXT,
        exercise_description TEXT,
        exercise_initial_code TEXT,
        exercise_hint TEXT,
        FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE,
        INDEX idx_lesson_order (lesson_id, section_order)
      )
    `);

    await connection.execute(`
      CREATE TABLE IF NOT EXISTS user_progress (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        lesson_id INT NOT NULL,
        completed BOOLEAN DEFAULT FALSE,
        completed_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE,
        UNIQUE KEY unique_user_lesson (user_id, lesson_id)
      )
    `);

    console.log('Base de datos inicializada correctamente');
    await connection.end();
  } catch (error) {
    console.error('Error inicializando base de datos:', error);
  }
}

initializeDatabase().then(() => {
  app.listen(PORT, () => {
    console.log(`Servidor corriendo en puerto ${PORT}`);
  });
});