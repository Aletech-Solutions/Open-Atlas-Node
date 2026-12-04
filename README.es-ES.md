

# AtlasNode - Plano de Control para Homelab de Código Abierto

![AtlasNode](https://img.shields.io/badge/AtlasNode-v1.0.0-blue)
![License](https://img.shields.io/badge/license-MIT-green)

AtlasNode es una plataforma de gestión para homelab de código abierto y potente que te permite monitorear, controlar y administrar múltiples servidores de forma centralizada desde un único panel web.

## Capturas de Pantalla

### Vista General del Panel
![Dashboard](images/example_1.png)
*Monitoreo en tiempo real de todos tus equipos con métricas y estado en vivo*

### Detalles del Equipo y Terminal
![Machine Details](images/example_2.png)
*Información detallada del sistema y acceso a terminal SSH basado en web*

### Monitoreo y Descubrimiento del Sistema
![System Monitoring](images/example_3.png)
*Rastrea sesiones de pantalla, puertos abiertos y especificaciones del sistema*

## Características

- **Instalación de Agente Sin Interacción**: Agrega equipos mediante credenciales SSH; el agente se instala automáticamente
- **Monitoreo en Tiempo Real**: Métricas del sistema en vivo (CPU, memoria, disco, red)
- **Control Remoto**: Ejecuta comandos, reinicia y apaga equipos desde el panel
- **Terminal SSH Basada en Web**: Accede a tus equipos directamente desde el navegador
- **Control de Acceso Basado en Roles**: Roles de administrador y espectador
- **Actualizaciones en Vivo con WebSocket**: Cambios de estado y métricas en tiempo real
- **Registros de Auditoría**: Rastrea todas las acciones y cambios
- **Arquitectura Centrada en Docker**: Despliegue sencillo con Docker Compose
- **Seguro por Defecto**: Credenciales encriptadas, autenticación JWT, autenticación de agente basada en tokens

## Inicio Rápido

### Requisitos Previos

- Docker y Docker Compose instalados
- Linux, macOS o Windows con WSL2

### Instalación

1. Clona el repositorio:
```bash
git clone https://github.com/Aletech-Solutions/Open-Atlas-Node.git
cd atlasnode
```

2. Ejecuta el script de configuración:
```bash
chmod +x scripts/setup.sh
./scripts/setup.sh
```

El script de configuración realizará lo siguiente:
- Generará una clave secreta JWT segura y una contraseña para la base de datos
- **Solicitará la dirección IP de tu servidor** (requerido para los agentes)
- Creará el archivo `.env` con la configuración adecuada
- Compilará e iniciará los contenedores de Docker

3. Accede al panel en `http://localhost:3000`

4. Registra tu primer usuario (automáticamente se convertirá en administrador)

5. Agrega tu primer equipo a través del botón "Add Machine"

**⚠️ IMPORTANTE**: Antes de agregar equipos, asegúrate de que `BACKEND_HOST` esté configurado en `.env` con la dirección IP de tu servidor. Consulta [CONFIGURATION.md](CONFIGURATION.md) para más detalles.

## Arquitectura

AtlasNode consta de tres componentes principales:

### Servidor de Control (Backend + Frontend)
- **Backend**: API REST con Express.js y soporte para WebSocket
- **Frontend**: Panel en React.js con actualizaciones en tiempo real
- **Base de Datos**: PostgreSQL para almacenamiento persistente

### API del Agente
- Servicio ligero en Node.js instalado en cada equipo administrado
- Recopila métricas del sistema utilizando `systeminformation`
- Expone puntos finales REST para control remoto
- Envía latidos (heartbeat) al servidor de control

### Autoinstalador
- Instalación sin interacción basada en SSH
- Detecta el sistema operativo y la arquitectura
- Instala dependencias y configura el agente
- Configura un servicio systemd para inicio automático

## Stack Tecnológico

**Backend:**
- Express.js
- PostgreSQL
- WebSocket (ws)
- SSH2 (para instalación del agente)
- Autenticación JWT
- Encriptación de contraseñas con bcrypt

**Frontend:**
- React 18
- Vite
- TailwindCSS
- Recharts (visualización de métricas)
- XTerm.js (terminal web)
- Axios

**Agente:**
- Node.js
- Express
- systeminformation

**Infraestructura:**
- Docker & Docker Compose
- Nginx (producción)

## Configuración

La configuración se realiza mediante variables de entorno en el archivo `.env`:

```env
# Database
DB_NAME=atlasnode
DB_USER=atlasnode
DB_PASSWORD=secure_password_here

# Backend
JWT_SECRET=your_long_random_secret
JWT_EXPIRES_IN=7d

# Ports
BACKEND_PORT=5000
FRONTEND_PORT=3000

# IMPORTANT: Agent Installation Configuration
# Set the IP/hostname where your control server is accessible
# This is required for agents to connect back to the control server
BACKEND_HOST=192.168.1.100    # Your server's IP address
# OR
BACKEND_URL=http://192.168.1.100:5000    # Full URL with protocol and port
```

### Importante: Configuración de la Comunicación del Agente

**Antes de agregar equipos**, debes configurar cómo los agentes alcanzarán el servidor de control:

1. **Busca la dirección IP de tu servidor**:
   ```bash
   # Linux/Mac
   ip addr show | grep inet
   # O
   hostname -I
   ```

2. **Configura en el archivo `.env`**:
   ```bash
   # Opción 1: Establecer solo el host (más sencillo)
   BACKEND_HOST=192.168.1.100
   
   # Opción 2: Establecer URL completa (más control)
   BACKEND_URL=http://192.168.1.100:5000
   ```

3. **Reinicia los servicios**:
   ```bash
   docker-compose down
   docker-compose up -d
   ```

**Nota**: Si no configurás `BACKEND_HOST` o `BACKEND_URL`, los agentes intentarán conectarse a `localhost` y ¡fallarán!

## Documentación de la API

### Autenticación
- `POST /api/auth/register` - Registrar nuevo usuario
- `POST /api/auth/login` - Iniciar sesión
- `GET /api/auth/me` - Obtener usuario actual

### Equipos
- `GET /api/machines` - Listar todos los equipos
- `GET /api/machines/:id` - Obtener detalles del equipo
- `POST /api/machines` - Agregar nuevo equipo (solo administrador)
- `DELETE /api/machines/:id` - Eliminar equipo (solo administrador)
- `POST /api/machines/:id/action` - Ejecutar acción en el equipo
- `GET /api/machines/:id/metrics` - Obtener métricas históricas

### Terminal
- `POST /api/terminal/create/:machineId` - Crear sesión SSH
- `POST /api/terminal/write/:sessionId` - Enviar datos a la terminal
- `GET /api/terminal/read/:sessionId` - Leer salida de la terminal (SSE)
- `DELETE /api/terminal/:sessionId` - Cerrar sesión de terminal

## Mejores Prácticas de Seguridad

1. **Cambiar Credenciales Predeterminadas**: Actualiza todas las contraseñas en `.env`
2. **Usar una Clave JWT Segura**: Genera con `openssl rand -hex 32`
3. **HTTPS en Producción**: Usa un proxy inverso (Nginx, Caddy)
4. **Reglas de Firewall**: Restringe los puertos del agente (7777) solo al servidor de control
5. **Autenticación con Clave SSH**: Prefiere claves SSH sobre contraseñas
6. **Actualizaciones Regulares**: Mantén las dependencias y el sistema operativo actualizados
7. **Registros de Auditoría**: Monitorea los registros de auditoría regularmente

## Respaldo y Restauración

### Respaldo
```bash
./scripts/backup.sh
```

### Restauración
```bash
gunzip < backups/atlasnode_backup_TIMESTAMP.sql.gz | \
  docker-compose exec -T database psql -U atlasnode atlasnode
```

## Documentación

- **[CONFIGURATION.md](CONFIGURATION.md)** - Guía completa de configuración (comunicación del agente, variables de entorno)
- **[API.md](API.md)** - Documentación de la API
- **[CONTRIBUTING.md](CONTRIBUTING.md)** - Directrices de contribución
- **[agent/README-INSTALLATION.md](agent/README-INSTALLATION.md)** - Guía de instalación manual del agente

## Actualización

```bash
./scripts/update.sh
```

## Desarrollo

### Ejecución Local (Modo de Desarrollo)

**Backend:**
```bash
cd backend
npm install
npm run dev
```

**Frontend:**
```bash
cd frontend
npm install
npm run dev
```

**Agente:**
```bash
cd agent
npm install
cp config.example.json config.json
# Edit config.json with your settings
npm start
```

### Instalación Manual del Agente (con Inicio Automático)

Para una instalación manual del agente con reinicio automático al reiniciar el sistema:

**Linux:**
```bash
cd agent
cp config.example.json config.json
# Edit config.json with your settings
chmod +x install.sh
sudo ./install.sh
```

**Windows:**
```cmd
cd agent
copy config.example.json config.json
REM Edit config.json with your settings
install.bat
```

Consulta [agent/README-INSTALLATION.md](agent/README-INSTALLATION.md) para instrucciones detalladas de instalación.

El agente hará lo siguiente:
- ✓ Iniciar automáticamente al arrancar el sistema
- ✓ Reiniciarse automáticamente si falla
- ✓ Esperar la disponibilidad de la red antes de iniciar
- ✓ Registrar en el journal del sistema (Linux) o Visor de Eventos (Windows)

## Solución de Problemas

### Fallo en la Instalación del Agente
- Verifica las credenciales SSH
- Verifica la conectividad de red
- Asegúrate de que el equipo destino tenga acceso sudo
- Revisa los registros del backend: `docker-compose logs backend`

### El Equipo aparece como Sin Conexión
- Verifica que el agente esté ejecutándose: `systemctl status atlasnode-agent`
- Revisa las reglas del firewall
- Verifica el token del agente en `/opt/atlasnode-agent/config.json`
- Revisa los registros del agente: `journalctl -u atlasnode-agent -f`
- Asegúrate de que el agente esté habilitado para iniciar al arrancar: `systemctl is-enabled atlasnode-agent`

### WebSocket no se Conecta
- Revisa la consola del navegador en busca de errores
- Verifica la configuración de CORS en el backend
- Revisa la configuración de la URL de WebSocket

## Contribuir

¡Las contribuciones son bienvenidas! No dudes en enviar un Pull Request.

1. Haz un fork del repositorio
2. Crea tu rama de características (`git checkout -b feature/AmazingFeature`)
3. Haz commit de tus cambios (`git commit -m 'Add some AmazingFeature'`)
4. Haz push a la rama (`git push origin feature/AmazingFeature`)
5. Abre un Pull Request

## Licencia

Este proyecto está licenciado bajo la Licencia MIT - consulta el archivo [LICENSE](LICENSE) para más detalles.

## Soporte

- GitHub Issues: [Reporta errores o solicita características](https://github.com/Aletech-Solutions/Open-Atlas-Node/issues)
- Documentación: [Documentación completa](https://github.com/Aletech-Solutions/Open-Atlas-Node/wiki)

## Hoja de Ruta

- [ ] Monitoreo de contenedores Docker
- [ ] Integración con Proxmox
- [ ] Sistema de alertas (correo electrónico, webhook)
- [ ] Aplicación móvil
- [ ] Sistema de plugins
- [ ] Espacios de trabajo multiusuario
- [ ] Ejecución de playbooks de Ansible
- [ ] Visualización de topología de red

---

Hecho con ❤️
