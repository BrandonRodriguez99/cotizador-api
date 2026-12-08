require("dotenv").config();
require("dns").setDefaultResultOrder("ipv4first");
const express = require("express");
const cors = require("cors");
const sql = require("mssql");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const nodemailer = require("nodemailer");
const path = require("path");
const fs = require("fs");
const cloudinary = require("cloudinary").v2;

const SMTP_USER = process.env.SMTP_USER || "";
const SMTP_PASS = process.env.SMTP_PASS || "";
const APP_URL   = process.env.APP_URL   || "https://cotizador-web-coral.vercel.app";

cloudinary.config({
  cloud_name:  process.env.CLOUDINARY_CLOUD_NAME  || "kcj1hrdy",
  api_key:     process.env.CLOUDINARY_API_KEY     || "141477992514236",
  api_secret:  process.env.CLOUDINARY_API_SECRET  || "EzH_SCIZtJm9t902Wopf8lwwjOc",
});


const app = express();
const JWT_SECRET = process.env.JWT_SECRET || "udat-cotizador-secret-2024";

app.use(cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.options(/.*/, cors({
  origin: true,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '25mb' }));

// Directorio para archivos de facturas
const FACTURAS_DIR = path.join(__dirname, 'uploads', 'facturas');
if (!fs.existsSync(FACTURAS_DIR)) fs.mkdirSync(FACTURAS_DIR, { recursive: true });

// CONFIG SQL
const config = {
  user:     process.env.DB_USER     || "BiBandonRodriguez",
  password: process.env.DB_PASSWORD || "BiRodriguez2024#$.#",
  server:   process.env.DB_SERVER   || "udatserver.southcentralus.cloudapp.azure.com",
  database: process.env.DB_NAME     || "biUDAT",
  port:     Number(process.env.DB_PORT) || 1433,
  options: {
    encrypt: false,
    trustServerCertificate: true,
  },
};

// POOL secundario — base UDAT (para consulta de Operadores/alumnos)
let poolUDAT;
const _cpUDAT = new sql.ConnectionPool({
  user:     process.env.UDAT_DB_USER     || "tandita",
  password: process.env.UDAT_DB_PASSWORD || "tandita#2023$#",
  server:   process.env.UDAT_DB_SERVER   || "udatserver.southcentralus.cloudapp.azure.com",
  database: process.env.UDAT_DB_NAME     || "UDAT",
  port:     Number(process.env.DB_PORT)  || 1433,
  options:  { encrypt: false, trustServerCertificate: true },
});
_cpUDAT.connect()
  .then(p => { poolUDAT = p; console.log('✅ Conectado a UDAT'); })
  .catch(e => console.log('❌ Error UDAT:', e.message));


// CONEXIÓN SQL
let pool;
let visitasPK   = 'VisitaId'; // nombre real de la PK de Visitas, detectado al startup
let visitasCols = new Set(); // columnas que realmente existen en dbo.VisitasSeguridad

sql
  .connect(config)
  .then((p) => {
    pool = p;
    console.log("✅ Conectado a SQL Server");

    (async () => {
      try {
        await pool.request().query(`
          IF OBJECT_ID('dbo.ConceptosCosto','U') IS NOT NULL
            AND NOT EXISTS(SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.ConceptosCosto') AND name = 'TipoCosto')
          BEGIN
            ALTER TABLE dbo.ConceptosCosto ADD TipoCosto VARCHAR(50) NULL;
          END
        `);
        console.log("✅ Asegurada columna TipoCosto");

        await pool.request().query(`
          IF OBJECT_ID('dbo.Proveedores','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Proveedores (
              ProveedorId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre NVARCHAR(250) NOT NULL,
              RFC NVARCHAR(50) NULL,
              Correo NVARCHAR(150) NULL,
              Telefono NVARCHAR(50) NULL,
              Contacto NVARCHAR(200) NULL,
              Activo BIT NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FechaModificacion DATETIME2 NULL
            );
          END

          IF OBJECT_ID('dbo.UnidadesNegocio','U') IS NULL
          BEGIN
            CREATE TABLE dbo.UnidadesNegocio (
              UnidadNegocioId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre NVARCHAR(250) NOT NULL,
              Responsable NVARCHAR(200) NULL,
              Area NVARCHAR(200) NULL,
              Activo BIT NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FechaModificacion DATETIME2 NULL
            );
          END

          IF OBJECT_ID('dbo.OrdenesCompra','U') IS NULL
          BEGIN
            CREATE TABLE dbo.OrdenesCompra (
              OrdenCompraId INT IDENTITY(1,1) PRIMARY KEY,
              Folio NVARCHAR(50) NOT NULL,
              UnidadNegocioId INT NOT NULL,
              ProveedorId INT NOT NULL,
              Fecha DATE NOT NULL,
              Observaciones NVARCHAR(2000) NULL,
              Subtotal DECIMAL(18,2) NOT NULL DEFAULT 0,
              Iva DECIMAL(18,2) NOT NULL DEFAULT 0,
              Total DECIMAL(18,2) NOT NULL DEFAULT 0,
              Creador NVARCHAR(150) NULL,
              Rechazado BIT NOT NULL DEFAULT 0,
              RechazadoPor NVARCHAR(150) NULL,
              FechaRechazo DATETIME2 NULL,
              MotivoRechazo NVARCHAR(1000) NULL,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              ModificadoPor NVARCHAR(150) NULL,
              FechaModificacion DATETIME2 NULL,
              FOREIGN KEY (UnidadNegocioId) REFERENCES dbo.UnidadesNegocio(UnidadNegocioId),
              FOREIGN KEY (ProveedorId) REFERENCES dbo.Proveedores(ProveedorId)
            );
          END

          IF OBJECT_ID('dbo.OrdenesCompraLineas','U') IS NULL
          BEGIN
            CREATE TABLE dbo.OrdenesCompraLineas (
              OrdenCompraLineaId INT IDENTITY(1,1) PRIMARY KEY,
              OrdenCompraId INT NOT NULL,
              Cantidad DECIMAL(18,2) NOT NULL DEFAULT 1,
              Descripcion NVARCHAR(1000) NOT NULL,
              UnidadMedida NVARCHAR(100) NULL,
              PrecioUnitario DECIMAL(18,2) NOT NULL DEFAULT 0,
              Total DECIMAL(18,2) NOT NULL DEFAULT 0,
              OrdenLinea INT NULL,
              ProductoId INT NULL,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (OrdenCompraId) REFERENCES dbo.OrdenesCompra(OrdenCompraId)
            );
          END

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompraLineas') AND name='ProductoId')
            ALTER TABLE dbo.OrdenesCompraLineas ADD ProductoId INT NULL;

          IF OBJECT_ID('dbo.OrdenesCompraAprobaciones','U') IS NULL
          BEGIN
            CREATE TABLE dbo.OrdenesCompraAprobaciones (
              OrdenCompraAprobacionId INT IDENTITY(1,1) PRIMARY KEY,
              OrdenCompraId INT NOT NULL,
              Paso INT NOT NULL,
              Etiqueta NVARCHAR(200) NOT NULL,
              Aprobado BIT NOT NULL DEFAULT 0,
              AprobadoPor NVARCHAR(150) NULL,
              FechaAprobacion DATETIME2 NULL,
              Comentarios NVARCHAR(1000) NULL,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (OrdenCompraId) REFERENCES dbo.OrdenesCompra(OrdenCompraId)
            );
          END

          -- Tablas de costos y participantes de cotizaciones (si no existen)
          IF OBJECT_ID('dbo.CotizacionCostos','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CotizacionCostos (
              CotizacionCostoId INT IDENTITY(1,1) PRIMARY KEY,
              CotizacionId INT NOT NULL,
              Concepto NVARCHAR(200) NULL,
              TipoCalculo NVARCHAR(100) NULL,
              Formula NVARCHAR(200) NULL,
              TipoCosto NVARCHAR(100) NULL,
              CostoUnitario DECIMAL(18,2) NOT NULL DEFAULT 0,
              Cantidad NVARCHAR(50) NULL,
              Total DECIMAL(18,2) NOT NULL DEFAULT 0,
              Orden INT NOT NULL DEFAULT 0
            );
          END

          IF OBJECT_ID('dbo.CotizacionParticipantes','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CotizacionParticipantes (
              CotizacionParticipanteId INT IDENTITY(1,1) PRIMARY KEY,
              CotizacionId INT NOT NULL,
              EmpleadoId INT NULL,
              NombreCompleto NVARCHAR(300) NULL,
              Empresa NVARCHAR(200) NULL,
              Factura2 NVARCHAR(200) NULL,
              Factura3 NVARCHAR(200) NULL,
              Observaciones NVARCHAR(MAX) NULL
            );
          END

          -- Columna TipoCosto en CotizacionCostos (puede que la tabla ya exista sin ella)
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.CotizacionCostos') AND name='TipoCosto')
            ALTER TABLE dbo.CotizacionCostos ADD TipoCosto NVARCHAR(100) NULL;

          -- Columnas de margen desglosado en Cotizaciones
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='MargenUtilidadPctDirectos')
            ALTER TABLE dbo.Cotizaciones ADD MargenUtilidadPctDirectos DECIMAL(18,4) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='MargenUtilidadPctIndirectos')
            ALTER TABLE dbo.Cotizaciones ADD MargenUtilidadPctIndirectos DECIMAL(18,4) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='MargenUtilidadDirectos')
            ALTER TABLE dbo.Cotizaciones ADD MargenUtilidadDirectos DECIMAL(18,2) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='MargenUtilidadIndirectos')
            ALTER TABLE dbo.Cotizaciones ADD MargenUtilidadIndirectos DECIMAL(18,2) NULL;

          -- Columnas de aprobación en Cotizaciones
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='AprobadoPor')
            ALTER TABLE dbo.Cotizaciones ADD AprobadoPor NVARCHAR(150) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='FechaAprobacion')
            ALTER TABLE dbo.Cotizaciones ADD FechaAprobacion DATETIME2 NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='ComentariosAprobacion')
            ALTER TABLE dbo.Cotizaciones ADD ComentariosAprobacion NVARCHAR(1000) NULL;

          -- Columnas de archivo en OrdenesCompraFacturas
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompraFacturas') AND name='ArchivoNombre')
            ALTER TABLE dbo.OrdenesCompraFacturas ADD ArchivoNombre NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompraFacturas') AND name='ArchivoContenido')
            ALTER TABLE dbo.OrdenesCompraFacturas ADD ArchivoContenido VARBINARY(MAX) NULL;

          -- Agregar columna Tipo a OrdenesCompra si no existe
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Tipo')
            ALTER TABLE dbo.OrdenesCompra ADD Tipo NVARCHAR(20) NOT NULL CONSTRAINT DF_OC_Tipo DEFAULT 'compras';

          -- Soft delete en OrdenesCompra
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Activo')
            ALTER TABLE dbo.OrdenesCompra ADD Activo BIT NOT NULL CONSTRAINT DF_OC_Activo DEFAULT 1;

          -- Columna Destino en OrdenesCompra
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Destino')
            ALTER TABLE dbo.OrdenesCompra ADD Destino NVARCHAR(100) NULL;

          -- Columna ConIva en OrdenesCompra
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='ConIva')
            ALTER TABLE dbo.OrdenesCompra ADD ConIva BIT NOT NULL CONSTRAINT DF_OC_ConIva DEFAULT 1;

          -- Folio debe ser nullable para el patrón insert→getID→updateFolio
          IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Folio' AND is_nullable=0)
            ALTER TABLE dbo.OrdenesCompra ALTER COLUMN Folio NVARCHAR(50) NULL;

          -- Fix: actualizar nombre de usuario renombrado en OCs y tablas relacionadas
          UPDATE dbo.OrdenesCompra SET Creador = 'Fernanda Rivas' WHERE Creador = 'Fernanda Mata Villarreal';
          UPDATE dbo.OrdenesCompra SET ModificadoPor = 'Fernanda Rivas' WHERE ModificadoPor = 'Fernanda Mata Villarreal';
          UPDATE dbo.OrdenesCompra SET RechazadoPor = 'Fernanda Rivas' WHERE RechazadoPor = 'Fernanda Mata Villarreal';
          UPDATE dbo.OrdenesCompraAprobaciones SET AprobadoPor = 'Fernanda Rivas' WHERE AprobadoPor = 'Fernanda Mata Villarreal';

          -- Columnas adicionales en Cursos
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cursos') AND name='Costo')
            ALTER TABLE dbo.Cursos ADD Costo DECIMAL(18,2) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cursos') AND name='Horas')
            ALTER TABLE dbo.Cursos ADD Horas DECIMAL(10,2) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cursos') AND name='TipoCurso')
            ALTER TABLE dbo.Cursos ADD TipoCurso NVARCHAR(50) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cursos') AND name='Descripcion')
            ALTER TABLE dbo.Cursos ADD Descripcion NVARCHAR(500) NULL;

          -- Columna Costo en Coaches
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Coaches') AND name='Costo')
            ALTER TABLE dbo.Coaches ADD Costo DECIMAL(18,2) NULL;

          -- Hacer nullable las FKs de Cotizaciones (cursos Mandatorio no tienen CoachId)
          IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='CoachId' AND is_nullable=0)
            ALTER TABLE dbo.Cotizaciones ALTER COLUMN CoachId INT NULL;
          IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='ClienteId' AND is_nullable=0)
            ALTER TABLE dbo.Cotizaciones ALTER COLUMN ClienteId INT NULL;
          IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='CursoId' AND is_nullable=0)
            ALTER TABLE dbo.Cotizaciones ALTER COLUMN CursoId INT NULL;
          IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Cotizaciones') AND name='ModalidadId' AND is_nullable=0)
            ALTER TABLE dbo.Cotizaciones ALTER COLUMN ModalidadId INT NULL;

          -- Columnas extendidas para SolicitudesFondos (datos de pago)
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Terminal')
            ALTER TABLE dbo.SolicitudesFondos ADD Terminal NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='FechaPago')
            ALTER TABLE dbo.SolicitudesFondos ADD FechaPago DATE NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='FormaPago')
            ALTER TABLE dbo.SolicitudesFondos ADD FormaPago NVARCHAR(20) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Moneda')
            ALTER TABLE dbo.SolicitudesFondos ADD Moneda NVARCHAR(20) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='EntregarA')
            ALTER TABLE dbo.SolicitudesFondos ADD EntregarA NVARCHAR(20) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='NombreBanco')
            ALTER TABLE dbo.SolicitudesFondos ADD NombreBanco NVARCHAR(200) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Ciudad')
            ALTER TABLE dbo.SolicitudesFondos ADD Ciudad NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='EstadoBanco')
            ALTER TABLE dbo.SolicitudesFondos ADD EstadoBanco NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Pais')
            ALTER TABLE dbo.SolicitudesFondos ADD Pais NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='NumSucursal')
            ALTER TABLE dbo.SolicitudesFondos ADD NumSucursal NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='NombreSucursal')
            ALTER TABLE dbo.SolicitudesFondos ADD NombreSucursal NVARCHAR(200) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Swift')
            ALTER TABLE dbo.SolicitudesFondos ADD Swift NVARCHAR(50) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='NumCuenta')
            ALTER TABLE dbo.SolicitudesFondos ADD NumCuenta NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='ClaveInterbancaria')
            ALTER TABLE dbo.SolicitudesFondos ADD ClaveInterbancaria NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='AEA')
            ALTER TABLE dbo.SolicitudesFondos ADD AEA NVARCHAR(100) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Aprobado1')
            ALTER TABLE dbo.SolicitudesFondos ADD Aprobado1 BIT NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='AprobadoPor1')
            ALTER TABLE dbo.SolicitudesFondos ADD AprobadoPor1 NVARCHAR(150) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='FechaAprobacion1')
            ALTER TABLE dbo.SolicitudesFondos ADD FechaAprobacion1 DATETIME2 NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='Aprobado2')
            ALTER TABLE dbo.SolicitudesFondos ADD Aprobado2 BIT NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='AprobadoPor2')
            ALTER TABLE dbo.SolicitudesFondos ADD AprobadoPor2 NVARCHAR(150) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesFondos') AND name='FechaAprobacion2')
            ALTER TABLE dbo.SolicitudesFondos ADD FechaAprobacion2 DATETIME2 NULL;

          -- Órdenes de Mantenimiento
          IF OBJECT_ID('dbo.OrdenesMantenimiento','U') IS NULL
            CREATE TABLE dbo.OrdenesMantenimiento (
              OrdenMantenimientoId INT IDENTITY(1,1) PRIMARY KEY,
              Folio              NVARCHAR(50)   NULL,
              Departamento       NVARCHAR(200)  NULL,
              FechaReporte       DATE           NULL,
              NombreSolicita     NVARCHAR(300)  NULL,
              Puesto             NVARCHAR(200)  NULL,
              Equipo             NVARCHAR(200)  NULL,
              Codigo             NVARCHAR(100)  NULL,
              RazonOrden         NVARCHAR(100)  NULL,
              DescripcionFalla   NVARCHAR(MAX)  NULL,
              TipoFalla          NVARCHAR(100)  NULL,
              FechaTerminacion   DATE           NULL,
              DescripcionMantenimiento NVARCHAR(MAX) NULL,
              TecnicoResponsable NVARCHAR(300)  NULL,
              UsuarioEquipo      NVARCHAR(300)  NULL,
              Estado             NVARCHAR(50)   NOT NULL DEFAULT 'Pendiente',
              CreadoPor          NVARCHAR(150)  NULL,
              FechaCreacion      DATETIME2      NOT NULL DEFAULT SYSUTCDATETIME(),
              OrdenCompraId      INT            NULL,
              Activo             BIT            NOT NULL DEFAULT 1
            );

          IF OBJECT_ID('dbo.OrdenesMantenimientoMateriales','U') IS NULL
            CREATE TABLE dbo.OrdenesMantenimientoMateriales (
              MaterialId              INT IDENTITY(1,1) PRIMARY KEY,
              OrdenMantenimientoId    INT NOT NULL,
              Material                NVARCHAR(500) NULL,
              Cantidad                NVARCHAR(100) NULL,
              ProductoId              INT NULL,
              FOREIGN KEY (OrdenMantenimientoId) REFERENCES dbo.OrdenesMantenimiento(OrdenMantenimientoId)
            );

          -- Columna ProductoId en materiales (si la tabla ya existía sin ella)
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesMantenimientoMateriales') AND name='ProductoId')
            ALTER TABLE dbo.OrdenesMantenimientoMateriales ADD ProductoId INT NULL;

          -- Inventario de materiales
          IF OBJECT_ID('dbo.Inventario','U') IS NULL
            CREATE TABLE dbo.Inventario (
              ProductoId      INT IDENTITY(1,1) PRIMARY KEY,
              NombreProducto  NVARCHAR(300) NOT NULL,
              Descripcion     NVARCHAR(500) NULL,
              UnidadMedida    NVARCHAR(100) NULL DEFAULT 'pza',
              CantidadMinima  DECIMAL(10,2) NOT NULL DEFAULT 0,
              CantidadReal    DECIMAL(10,2) NOT NULL DEFAULT 0,
              Precio          DECIMAL(18,2) NULL DEFAULT 0,
              Activo          BIT NOT NULL DEFAULT 1,
              FechaCreacion   DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );

          IF OBJECT_ID('dbo.InventarioMovimientos','U') IS NULL
            CREATE TABLE dbo.InventarioMovimientos (
              MovimientoId         INT IDENTITY(1,1) PRIMARY KEY,
              ProductoId           INT NOT NULL,
              TipoMovimiento       NVARCHAR(50)  NOT NULL,
              Cantidad             DECIMAL(10,2) NOT NULL,
              CantidadAnterior     DECIMAL(10,2) NOT NULL DEFAULT 0,
              OrdenMantenimientoId INT NULL,
              OrdenCompraId        INT NULL,
              Usuario              NVARCHAR(150) NULL,
              Referencia           NVARCHAR(300) NULL,
              Fecha                DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (ProductoId) REFERENCES dbo.Inventario(ProductoId)
            );

          IF OBJECT_ID('dbo.OrdenesCompraFacturas','U') IS NULL
          BEGIN
            CREATE TABLE dbo.OrdenesCompraFacturas (
              FacturaId INT IDENTITY(1,1) PRIMARY KEY,
              OrdenCompraId INT NOT NULL,
              NumeroFactura NVARCHAR(100) NOT NULL,
              FechaFactura DATE NOT NULL,
              Monto DECIMAL(18,2) NOT NULL DEFAULT 0,
              Observaciones NVARCHAR(2000) NULL,
              RegistradoPor NVARCHAR(150) NULL,
              FechaRegistro DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (OrdenCompraId) REFERENCES dbo.OrdenesCompra(OrdenCompraId)
            );
          END

          IF OBJECT_ID('dbo.SolicitudesFondos','U') IS NULL
          BEGIN
            CREATE TABLE dbo.SolicitudesFondos (
              SolicitudId INT IDENTITY(1,1) PRIMARY KEY,
              OrdenCompraId INT NOT NULL,
              FacturaId INT NULL,
              Folio NVARCHAR(50) NOT NULL,
              Monto DECIMAL(18,2) NOT NULL DEFAULT 0,
              Concepto NVARCHAR(2000) NULL,
              Estado NVARCHAR(50) NOT NULL DEFAULT 'pendiente',
              CreadoPor NVARCHAR(150) NULL,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (OrdenCompraId) REFERENCES dbo.OrdenesCompra(OrdenCompraId)
            );
          END

          IF OBJECT_ID('dbo.EvaluacionesProveedor','U') IS NULL
          BEGIN
            CREATE TABLE dbo.EvaluacionesProveedor (
              EvaluacionId INT IDENTITY(1,1) PRIMARY KEY,
              OrdenCompraId INT NOT NULL,
              Tipo NVARCHAR(20) NOT NULL DEFAULT 'compras',
              Criterios NVARCHAR(MAX) NULL,
              PuntajeCalidad DECIMAL(5,2) NULL,
              PuntajeTiempos DECIMAL(5,2) NULL,
              PuntajeCantidad DECIMAL(5,2) NULL,
              PuntajePosventa DECIMAL(5,2) NULL,
              PuntajeTotal DECIMAL(5,2) NULL,
              Observaciones NVARCHAR(2000) NULL,
              Departamento NVARCHAR(200) NULL,
              Evaluador NVARCHAR(150) NULL,
              FechaEvaluacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (OrdenCompraId) REFERENCES dbo.OrdenesCompra(OrdenCompraId)
            );
          END

          IF OBJECT_ID('dbo.Modalidades','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Modalidades (
              ModalidadId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre NVARCHAR(250) NOT NULL,
              Descripcion NVARCHAR(1000) NULL,
              Activo BIT NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FechaModificacion DATETIME2 NULL
            );
          END
        `);
        console.log("✅ Tablas de catálogos aseguradas");

        // Tablas de autenticación
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'Usuarios' AND schema_id = SCHEMA_ID('dbo'))
          BEGIN
            CREATE TABLE dbo.Usuarios (
              UsuarioId         INT IDENTITY(1,1) PRIMARY KEY,
              Correo            NVARCHAR(150) NOT NULL,
              PasswordHash      NVARCHAR(255) NOT NULL,
              Nombre            NVARCHAR(200) NOT NULL,
              Rol               NVARCHAR(50)  NOT NULL DEFAULT 'empleado',
              DebeReiniciarPass BIT           NOT NULL DEFAULT 1,
              Activo            BIT           NOT NULL DEFAULT 1,
              FechaCreacion     DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
              UltimoAcceso      DATETIME2     NULL,
              CONSTRAINT UQ_Usuarios_Correo UNIQUE (Correo)
            )
          END
        `);

        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'TokensRecuperacion' AND schema_id = SCHEMA_ID('dbo'))
          BEGIN
            CREATE TABLE dbo.TokensRecuperacion (
              TokenId       INT IDENTITY(1,1) PRIMARY KEY,
              UsuarioId     INT           NOT NULL,
              Token         NVARCHAR(20)  NOT NULL,
              Expiracion    DATETIME2     NOT NULL,
              Usado         BIT           NOT NULL DEFAULT 0,
              FechaCreacion DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
              CONSTRAINT FK_TokensRec_Usuarios FOREIGN KEY (UsuarioId) REFERENCES dbo.Usuarios(UsuarioId)
            )
          END
        `);

        const countRes = await pool.request().query("SELECT COUNT(*) AS total FROM dbo.Usuarios");
        if (countRes.recordset[0].total === 0) {
          const hash = await bcrypt.hash("Udat2024!", 10);
          await pool
            .request()
            .input("Correo", sql.NVarChar(150), "admin@udat.com")
            .input("Hash", sql.NVarChar(255), hash)
            .input("Nombre", sql.NVarChar(200), "Administrador")
            .input("Rol", sql.NVarChar(50), "admin")
            .query(`INSERT INTO dbo.Usuarios (Correo, PasswordHash, Nombre, Rol, DebeReiniciarPass)
                    VALUES (@Correo, @Hash, @Nombre, @Rol, 1)`);
          console.log("✅ Usuario admin creado: admin@udat.com / Udat2024!");
        }
        console.log("✅ Tablas de autenticación aseguradas");

        // ── Tablas del módulo de Seguridad ────────────────────────────────────
        await pool.request().query(`
          IF OBJECT_ID('dbo.Vehiculos','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Vehiculos (
              VehiculoId   INT IDENTITY(1,1) PRIMARY KEY,
              Marca        NVARCHAR(100) NOT NULL,
              Modelo       NVARCHAR(100) NOT NULL,
              Placa        NVARCHAR(20)  NOT NULL,
              Año          INT           NULL,
              Color        NVARCHAR(50)  NULL,
              Capacidad    INT           NULL,
              Activo       BIT           NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2    NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.Semirremolques','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Semirremolques (
              SemirremolqueId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(100) NOT NULL,
              Empresa         NVARCHAR(100) NULL,
              Marca           NVARCHAR(100) NULL,
              Año             INT           NULL,
              Activo          BIT           NOT NULL DEFAULT 1,
              FechaCreacion   DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );

            INSERT INTO dbo.Semirremolques (Nombre, Empresa, Marca, Año) VALUES
              (N'DOLLY D-52', N'LARMEX', N'LOZANO', 2006),
              (N'40118',      N'LARMEX', N'LOZANO', 2006),
              (N'40181',      N'LARMEX', N'LOZANO', 2011),
              (N'5302',       N'LARMEX', N'LUFKIN', 2004),
              (N'5303',       N'LARMEX', N'LUFKIN', 2004),
              (N'5304',       N'LARMEX', N'LUFKIN', 2004),
              (N'5309',       N'LARMEX', N'LUFKIN', 2004),
              (N'5370',       N'LARMEX', N'GREAT DANE', 2007),
              (N'53128',      N'LARMEX', N'LOZANO', 2008),
              (N'5347',       N'LARMEX', N'GREAT DANE', 2007),
              (N'53204',      N'LARMEX', N'HYUNDAI', 2009),
              (N'53101',      N'LARMEX', N'LOZANO', 2008);
          END

          IF OBJECT_ID('dbo.Extintores','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Extintores (
              ExtintorId       INT IDENTITY(1,1) PRIMARY KEY,
              Codigo           NVARCHAR(50)  NOT NULL,
              Tipo             NVARCHAR(50)  NULL,
              Ubicacion        NVARCHAR(300) NULL,
              FechaVencimiento DATE          NULL,
              Activo           BIT           NOT NULL DEFAULT 1,
              FechaCreacion    DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.PuntosRevision','U') IS NULL
          BEGIN
            CREATE TABLE dbo.PuntosRevision (
              PuntoRevisionId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(200) NOT NULL,
              Descripcion     NVARCHAR(500) NULL,
              Activo          BIT           NOT NULL DEFAULT 1,
              FechaCreacion   DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.AreasRevision','U') IS NULL
          BEGIN
            CREATE TABLE dbo.AreasRevision (
              AreaRevisionId  INT IDENTITY(1,1) PRIMARY KEY,
              PuntoRevisionId INT           NOT NULL,
              Nombre          NVARCHAR(200) NOT NULL,
              Activo          BIT           NOT NULL DEFAULT 1,
              FOREIGN KEY (PuntoRevisionId) REFERENCES dbo.PuntosRevision(PuntoRevisionId)
            );
          END
        `);

        await pool.request().query(`
          IF OBJECT_ID('dbo.Rondines','U') IS NOT NULL
            IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Rondines') AND name='RondinId')
              DROP TABLE dbo.Rondines;

          IF OBJECT_ID('dbo.Rondines','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Rondines (
              RondinId      INT IDENTITY(1,1) PRIMARY KEY,
              Folio         NVARCHAR(50)  NULL,
              Guardia       NVARCHAR(200) NULL,
              FechaInicio   DATETIME2     NULL,
              FechaFin      DATETIME2     NULL,
              Estado        NVARCHAR(50)  NOT NULL DEFAULT 'en_curso',
              Observaciones NVARCHAR(MAX) NULL,
              FechaCreacion DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.RondinesRegistros','U') IS NOT NULL
            IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.RondinesRegistros') AND name='RegistroId')
              DROP TABLE dbo.RondinesRegistros;

          IF OBJECT_ID('dbo.RondinesRegistros','U') IS NULL
          BEGIN
            CREATE TABLE dbo.RondinesRegistros (
              RegistroId              INT IDENTITY(1,1) PRIMARY KEY,
              RondinId                INT           NOT NULL,
              PuntoRevisionId         INT           NULL,
              AreaRevisionId          INT           NULL,
              Revisado                BIT           NOT NULL DEFAULT 0,
              HoraRevision            DATETIME2     NULL,
              TieneIncidencia         BIT           NOT NULL DEFAULT 0,
              NivelSeveridad          NVARCHAR(20)  NULL,
              DescripcionIncidencia   NVARCHAR(MAX) NULL,
              RequiereMantenimiento   BIT           NOT NULL DEFAULT 0,
              OrdenMantenimientoId    INT           NULL,
              FOREIGN KEY (RondinId)       REFERENCES dbo.Rondines(RondinId),
              FOREIGN KEY (PuntoRevisionId) REFERENCES dbo.PuntosRevision(PuntoRevisionId),
              FOREIGN KEY (AreaRevisionId)  REFERENCES dbo.AreasRevision(AreaRevisionId)
            );
          END

          IF OBJECT_ID('dbo.RevisionesExtintores','U') IS NULL
          BEGIN
            CREATE TABLE dbo.RevisionesExtintores (
              RevisionId         INT IDENTITY(1,1) PRIMARY KEY,
              ExtintorId         INT          NOT NULL,
              Guardia            NVARCHAR(200) NULL,
              FechaRevision      DATE         NOT NULL,
              PresionAdecuada    BIT          NULL,
              CondicionFisica    NVARCHAR(100) NULL,
              VencimientoVigente BIT          NULL,
              Observaciones      NVARCHAR(MAX) NULL,
              FechaCreacion      DATETIME2    NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (ExtintorId) REFERENCES dbo.Extintores(ExtintorId)
            );
          END

          IF OBJECT_ID('dbo.VisitasSeguridad','U') IS NULL
          BEGIN
            CREATE TABLE dbo.VisitasSeguridad (
              VisitaId        INT IDENTITY(1,1) PRIMARY KEY,
              Folio           NVARCHAR(50)  NULL,
              NombreVisitante NVARCHAR(300) NOT NULL,
              Empresa         NVARCHAR(200) NULL,
              Documento       NVARCHAR(100) NULL,
              TipoVisita      NVARCHAR(50)  NULL,
              AQuienVisita    NVARCHAR(300) NULL,
              Motivo          NVARCHAR(500) NULL,
              HoraEntrada     DATETIME2     NULL,
              HoraSalida      DATETIME2     NULL,
              Guardia         NVARCHAR(200) NULL,
              Observaciones   NVARCHAR(MAX) NULL,
              FechaCreacion   DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.OrdenesVehiculo','U') IS NULL
          BEGIN
            CREATE TABLE dbo.OrdenesVehiculo (
              OrdenVehiculoId      INT IDENTITY(1,1) PRIMARY KEY,
              Folio                NVARCHAR(50)   NULL,
              VehiculoId           INT            NULL,
              Solicitante          NVARCHAR(200)  NULL,
              Destino              NVARCHAR(300)  NULL,
              Motivo               NVARCHAR(500)  NULL,
              FechaSalidaEstimada  DATE           NULL,
              HoraSalidaEstimada   NVARCHAR(10)   NULL,
              Pasajeros            INT            NULL,
              Estado               NVARCHAR(50)   NOT NULL DEFAULT 'pendiente',
              AutorizadoPor        NVARCHAR(200)  NULL,
              FechaAutorizacion    DATETIME2      NULL,
              MotivoRechazo        NVARCHAR(500)  NULL,
              HoraSalidaReal       DATETIME2      NULL,
              HoraLlegada          DATETIME2      NULL,
              KmInicial            DECIMAL(10,2)  NULL,
              KmFinal              DECIMAL(10,2)  NULL,
              RegistradoPorSalida  NVARCHAR(200)  NULL,
              RegistradoPorLlegada NVARCHAR(200)  NULL,
              Observaciones        NVARCHAR(MAX)  NULL,
              FechaCreacion        DATETIME2      NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END
        `);
        // Columnas adicionales en RondinesRegistros (agregadas en v2)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.RondinesRegistros') AND name='FotoUrl')
            ALTER TABLE dbo.RondinesRegistros ADD FotoUrl NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.RondinesRegistros') AND name='OrdenMantenimientoId')
            ALTER TABLE dbo.RondinesRegistros ADD OrdenMantenimientoId INT NULL;
        `);
        // Columnas de fotos en OrdenesVehiculo (agregadas en v3)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoSalidaFrontal')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoSalidaFrontal NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoSalidaTrasero')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoSalidaTrasero NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoSalidaLateralIzq')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoSalidaLateralIzq NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoSalidaLateralDer')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoSalidaLateralDer NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoLlegadaFrontal')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoLlegadaFrontal NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoLlegadaTrasero')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoLlegadaTrasero NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoLlegadaLateralIzq')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoLlegadaLateralIzq NVARCHAR(500) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FotoLlegadaLateralDer')
            ALTER TABLE dbo.OrdenesVehiculo ADD FotoLlegadaLateralDer NVARCHAR(500) NULL;
          IF OBJECT_ID('dbo.OrdenesVehiculoAlumnos','U') IS NULL
            CREATE TABLE dbo.OrdenesVehiculoAlumnos (
              Id              INT IDENTITY(1,1) PRIMARY KEY,
              OrdenVehiculoId INT NOT NULL,
              OperadorId      INT NULL,
              Matricula       NVARCHAR(50) NULL,
              Nombre          NVARCHAR(300) NULL
            );
        `);
        console.log("✅ Tablas de seguridad aseguradas");

        // ── Tablas de Consumos de Limpieza y recepción de OC ─────────────────
        await pool.request().query(`
          IF OBJECT_ID('dbo.AreasConsumo','U') IS NULL
          BEGIN
            CREATE TABLE dbo.AreasConsumo (
              AreaConsumoId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre        NVARCHAR(200) NOT NULL,
              Activo        BIT NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.ConsumosLimpieza','U') IS NULL
          BEGIN
            CREATE TABLE dbo.ConsumosLimpieza (
              ConsumoId     INT IDENTITY(1,1) PRIMARY KEY,
              ProductoId    INT NOT NULL,
              AreaConsumoId INT NULL,
              Cantidad      DECIMAL(10,2) NOT NULL,
              Usuario       NVARCHAR(150) NOT NULL,
              Observaciones NVARCHAR(500) NULL,
              Fecha         DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (ProductoId) REFERENCES dbo.Inventario(ProductoId)
            );
          END

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Recepcionada')
            ALTER TABLE dbo.OrdenesCompra ADD Recepcionada BIT NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='FechaRecepcion')
            ALTER TABLE dbo.OrdenesCompra ADD FechaRecepcion DATETIME2 NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='RecibidoPor')
            ALTER TABLE dbo.OrdenesCompra ADD RecibidoPor NVARCHAR(150) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompraLineas') AND name='CantidadRecibida')
            ALTER TABLE dbo.OrdenesCompraLineas ADD CantidadRecibida DECIMAL(10,2) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Subtotal')
            ALTER TABLE dbo.OrdenesCompra ADD Subtotal DECIMAL(18,2) NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Iva')
            ALTER TABLE dbo.OrdenesCompra ADD Iva DECIMAL(18,2) NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesCompra') AND name='Total')
            ALTER TABLE dbo.OrdenesCompra ADD Total DECIMAL(18,2) NOT NULL DEFAULT 0;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.VisitasSeguridad') AND name='FechaCreacion')
            ALTER TABLE dbo.VisitasSeguridad ADD FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME();
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Rondines') AND name='FechaCreacion')
            ALTER TABLE dbo.Rondines ADD FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME();
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.OrdenesVehiculo') AND name='FechaCreacion')
            ALTER TABLE dbo.OrdenesVehiculo ADD FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME();
        `);
        console.log("✅ Tablas de consumos y recepción OC aseguradas");

        // Poblar visitasCols con las columnas reales de VisitasSeguridad
        visitasPK = 'VisitaId'; // siempre VisitaId en la nueva tabla
        try {
          const realCols = await pool.request().query(
            `SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.VisitasSeguridad')`
          );
          visitasCols = new Set(realCols.recordset.map(r => r.name));
          console.log(`✅ VisitasSeguridad cols: [${[...visitasCols].join(', ')}]`);
        } catch (e) { console.log('⚠️ VisitasSeguridad col detect:', e.message); }
        console.log('✅ Schema VisitasSeguridad listo');

        // Tabla Acceso Alumnos QR
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'RegistroAccesoAlumnos' AND schema_id = SCHEMA_ID('dbo'))
          BEGIN
            CREATE TABLE dbo.RegistroAccesoAlumnos (
              RegistroId    INT IDENTITY(1,1) PRIMARY KEY,
              OperadorId    INT           NULL,
              Matricula     NVARCHAR(100) NOT NULL,
              Nombre        NVARCHAR(300) NULL,
              TipoAcceso    NVARCHAR(20)  NOT NULL,
              FechaHora     DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
              RegistradoPor NVARCHAR(200) NULL
            )
          END
        `);
        console.log('✅ Tabla RegistroAccesoAlumnos asegurada');

        // Tabla de asistencia diaria por alumno
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'RegistroAsistenciaDiaria' AND schema_id = SCHEMA_ID('dbo'))
          BEGIN
            CREATE TABLE dbo.RegistroAsistenciaDiaria (
              AsistenciaId      INT IDENTITY(1,1) PRIMARY KEY,
              OperadorId        INT           NOT NULL,
              Matricula         NVARCHAR(100) NOT NULL,
              GeneracionId      INT           NOT NULL,
              Fecha             DATE          NOT NULL,
              Tipo              NVARCHAR(10)  NOT NULL,
              Horas             DECIMAL(5,1)  NOT NULL DEFAULT 0,
              EsAutoQR          BIT           NOT NULL DEFAULT 0,
              ModificadoPor     NVARCHAR(200) NULL,
              FechaModificacion DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
              CONSTRAINT UQ_AsistenciaDiaria UNIQUE (OperadorId, GeneracionId, Fecha)
            )
          END
        `);
        console.log('✅ Tabla RegistroAsistenciaDiaria asegurada');

        // Criterios de asistencia
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'CriterioAsistencia' AND schema_id = SCHEMA_ID('dbo'))
          BEGIN
            CREATE TABLE dbo.CriterioAsistencia (
              Tipo  NVARCHAR(10) PRIMARY KEY,
              Horas DECIMAL(5,1) NOT NULL,
              Label NVARCHAR(50) NOT NULL,
              Color NVARCHAR(20) NOT NULL
            )
            INSERT INTO dbo.CriterioAsistencia (Tipo, Horas, Label, Color) VALUES
              ('A',  12, 'Asistencia', '#16a34a'),
              ('MD',  4, 'Medio día',  '#d97706'),
              ('D',   0, 'Descanso',   '#6b7280'),
              ('F',   0, 'Falta',      '#dc2626'),
              ('I',   0, 'Incapacidad','#0891b2'),
              ('P',   0, 'Permiso',    '#7c3aed'),
              ('B',   0, 'Baja',       '#78350f')
          END
          -- Asegurar que los nuevos tipos existan en DBs ya creadas
          IF NOT EXISTS (SELECT 1 FROM dbo.CriterioAsistencia WHERE Tipo='F')
            INSERT INTO dbo.CriterioAsistencia VALUES ('F', 0, 'Falta', '#dc2626')
          IF NOT EXISTS (SELECT 1 FROM dbo.CriterioAsistencia WHERE Tipo='I')
            INSERT INTO dbo.CriterioAsistencia VALUES ('I', 0, 'Incapacidad', '#0891b2')
          IF NOT EXISTS (SELECT 1 FROM dbo.CriterioAsistencia WHERE Tipo='P')
            INSERT INTO dbo.CriterioAsistencia VALUES ('P', 0, 'Permiso', '#7c3aed')
          UPDATE dbo.CriterioAsistencia SET Label='Baja', Color='#78350f' WHERE Tipo='B' AND Label='Falta'
          UPDATE dbo.CriterioAsistencia SET Horas=0 WHERE Tipo IN ('I','P') AND Horas > 0
        `);
        console.log('✅ Tabla CriterioAsistencia asegurada');

        // ── Permisos de vistas por rol ────────────────────────────────────────
        await pool.request().query(`
          IF OBJECT_ID('dbo.PermisosRol','U') IS NULL
          BEGIN
            CREATE TABLE dbo.PermisosRol (
              Rol   NVARCHAR(50) NOT NULL,
              Vista NVARCHAR(50) NOT NULL,
              PRIMARY KEY (Rol, Vista)
            )
            INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES
              ('admin','dashboard'),('admin','inicio'),('admin','mantenimiento'),('admin','inventario'),
              ('admin','ordenesCompra'),('admin','registroProveedores'),('admin','cotizacion'),
              ('admin','historial'),('admin','aprobaciones'),('admin','asistencia'),
              ('admin','vehiculos'),('admin','seguridad'),('admin','cursos'),('admin','conceptos'),
              ('admin','coaches'),('admin','modalidades'),('admin','clientes'),('admin','proveedores'),
              ('admin','unidadesNegocio'),('admin','areasConsumo'),('admin','usuarios'),('admin','permisos'),
              ('autorizador1','dashboard'),('autorizador1','mantenimiento'),('autorizador1','inventario'),
              ('autorizador1','ordenesCompra'),('autorizador1','registroProveedores'),('autorizador1','cotizacion'),
              ('autorizador1','historial'),('autorizador1','aprobaciones'),('autorizador1','asistencia'),
              ('autorizador1','cursos'),('autorizador1','conceptos'),('autorizador1','coaches'),
              ('autorizador1','modalidades'),('autorizador1','clientes'),('autorizador1','proveedores'),
              ('autorizador1','unidadesNegocio'),('autorizador1','areasConsumo'),
              ('autorizador2','dashboard'),('autorizador2','mantenimiento'),('autorizador2','inventario'),
              ('autorizador2','ordenesCompra'),('autorizador2','registroProveedores'),('autorizador2','cotizacion'),
              ('autorizador2','historial'),('autorizador2','aprobaciones'),('autorizador2','asistencia'),
              ('autorizador2','cursos'),('autorizador2','conceptos'),('autorizador2','coaches'),
              ('autorizador2','modalidades'),('autorizador2','clientes'),('autorizador2','proveedores'),
              ('autorizador2','unidadesNegocio'),('autorizador2','areasConsumo'),
              ('empleado','inicio'),('empleado','mantenimiento'),('empleado','inventario'),
              ('empleado','ordenesCompra'),('empleado','registroProveedores'),('empleado','cotizacion'),
              ('empleado','historial'),('empleado','aprobaciones'),('empleado','asistencia'),
              ('empleado','cursos'),('empleado','conceptos'),('empleado','coaches'),
              ('empleado','modalidades'),('empleado','clientes'),('empleado','proveedores'),
              ('empleado','unidadesNegocio'),('empleado','areasConsumo'),
              ('jefe_mantenimiento','inicio'),('jefe_mantenimiento','mantenimiento'),('jefe_mantenimiento','inventario'),
              ('jefe_mantenimiento','ordenesCompra'),('jefe_mantenimiento','registroProveedores'),('jefe_mantenimiento','cotizacion'),
              ('jefe_mantenimiento','historial'),('jefe_mantenimiento','aprobaciones'),('jefe_mantenimiento','asistencia'),
              ('jefe_mantenimiento','cursos'),('jefe_mantenimiento','conceptos'),('jefe_mantenimiento','coaches'),
              ('jefe_mantenimiento','modalidades'),('jefe_mantenimiento','clientes'),('jefe_mantenimiento','proveedores'),
              ('jefe_mantenimiento','unidadesNegocio'),('jefe_mantenimiento','areasConsumo'),
              ('mantenimiento','mantenimiento'),
              ('seguridad','seguridad'),
              ('encargado_vehiculos','inicio'),('encargado_vehiculos','mantenimiento'),('encargado_vehiculos','inventario'),
              ('encargado_vehiculos','ordenesCompra'),('encargado_vehiculos','registroProveedores'),('encargado_vehiculos','cotizacion'),
              ('encargado_vehiculos','historial'),('encargado_vehiculos','aprobaciones'),('encargado_vehiculos','asistencia'),
              ('encargado_vehiculos','vehiculos'),('encargado_vehiculos','cursos'),('encargado_vehiculos','conceptos'),
              ('encargado_vehiculos','coaches'),('encargado_vehiculos','modalidades'),('encargado_vehiculos','clientes'),
              ('encargado_vehiculos','proveedores'),('encargado_vehiculos','unidadesNegocio'),('encargado_vehiculos','areasConsumo'),
              ('encargado_vehiculos','dvir'),('encargado_vehiculos','diesel'),('encargado_vehiculos','formularios')
          END
        `);
        console.log('✅ Tabla PermisosRol asegurada');

        // ── Migración: asegurar TODAS las vistas del admin ──
        const adminVistas = [
          'dashboard','inicio','mantenimiento','inventario','ordenesCompra','registroProveedores',
          'cotizacion','historial','aprobaciones','asistencia','vehiculos','seguridad',
          'cursos','conceptos','coaches','modalidades','clientes','proveedores',
          'unidadesNegocio','areasConsumo','usuarios','permisos','formularios',
          'dvir','diesel','cincos','academia','dormitorios','seguimientoOpt'
        ];
        for (const vista of adminVistas) {
          await pool.request().query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.PermisosRol WHERE Rol='admin' AND Vista='${vista}')
              INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES ('admin','${vista}')
          `);
        }

        // ── Migración: vistas dvir/diesel/formularios para encargado_vehiculos ──
        for (const vista of ['dvir', 'diesel', 'formularios']) {
          await pool.request().query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.PermisosRol WHERE Rol='encargado_vehiculos' AND Vista='${vista}')
              INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES ('encargado_vehiculos','${vista}')
          `);
        }

        // ── Migración: rol mentor_lider (mismos permisos vehiculos que encargado_vehiculos) ──
        for (const vista of ['inicio', 'vehiculos', 'seguridad']) {
          await pool.request().query(`
            IF NOT EXISTS (SELECT 1 FROM dbo.PermisosRol WHERE Rol='mentor_lider' AND Vista='${vista}')
              INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES ('mentor_lider','${vista}')
          `);
        }

        // ── Migración: ChampionId en CincoS_Areas ──
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.CincoS_Areas') AND name='ChampionId')
            ALTER TABLE dbo.CincoS_Areas ADD ChampionId INT NULL
        `);

        // ── Módulo DVIR ────────────────────────────────────────────────────────
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='DVIR' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.DVIR (
              DVIRId         INT IDENTITY(1,1) PRIMARY KEY,
              VehiculoId     INT,
              VehiculoNombre NVARCHAR(200),
              VIN            NVARCHAR(50),
              Ubicacion      NVARCHAR(500),
              Matricula      NVARCHAR(50),
              Odometro       DECIMAL(10,2),
              TipoInspeccion NVARCHAR(20),
              EstadoSeguridad NVARCHAR(20),
              Defectos       INT DEFAULT 0,
              CreadoPor      NVARCHAR(200),
              FechaCreacion  DATETIME DEFAULT GETDATE(),
              Eliminado      BIT DEFAULT 0
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='DVIRFoto' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.DVIRFoto (
              DVIRFotoId   INT IDENTITY(1,1) PRIMARY KEY,
              DVIRId       INT NOT NULL,
              Angulo       NVARCHAR(50),
              FotoUrl      NVARCHAR(1000),
              FechaCreacion DATETIME DEFAULT GETDATE()
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='DVIRPunto' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.DVIRPunto (
              DVIRPuntoId  INT IDENTITY(1,1) PRIMARY KEY,
              DVIRId       INT NOT NULL,
              Categoria    NVARCHAR(100),
              Nombre       NVARCHAR(200),
              Estado       NVARCHAR(10),
              FotoUrl      NVARCHAR(1000),
              Comentario   NVARCHAR(2000),
              FechaCreacion DATETIME DEFAULT GETDATE()
            )
        `);
        // Columna Resuelto en DVIRPunto (migración no destructiva)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.DVIRPunto') AND name='Resuelto')
            ALTER TABLE dbo.DVIRPunto ADD Resuelto BIT NOT NULL DEFAULT 0
        `);
        // Columnas de semirremolque en DVIR (migración no destructiva)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.DVIR') AND name='SemirremolqueId')
            ALTER TABLE dbo.DVIR ADD SemirremolqueId INT NULL
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.DVIR') AND name='SemirremolqueNombre')
            ALTER TABLE dbo.DVIR ADD SemirremolqueNombre NVARCHAR(200) NULL
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.DVIR') AND name='TipoDVIR')
            ALTER TABLE dbo.DVIR ADD TipoDVIR NVARCHAR(30) NULL
        `);
        console.log('✅ Tablas DVIR aseguradas');

        // ── ControlDiesel ──────────────────────────────────────────────────────
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='ControlDiesel' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.ControlDiesel (
              CargaId        INT IDENTITY(1,1) PRIMARY KEY,
              VehiculoId     INT NULL,
              VehiculoNombre NVARCHAR(200) NOT NULL,
              Fecha          DATE NOT NULL,
              Tipo           NVARCHAR(10) NOT NULL DEFAULT 'diesel',
              Litros         DECIMAL(10,2) NOT NULL,
              KmActual       INT NOT NULL,
              KmAnterior     INT NULL,
              KmRecorridos   INT NULL,
              Rendimiento    DECIMAL(10,2) NULL,
              ValorPesos     DECIMAL(12,2) NULL,
              FolioTicket    NVARCHAR(50) NULL,
              Terminal       NVARCHAR(200) NULL,
              OperadorNombre NVARCHAR(200) NULL,
              UrlFotoTicket  NVARCHAR(1000) NULL,
              CreadoPor      NVARCHAR(150) NULL,
              FechaRegistro  DATETIME NOT NULL DEFAULT GETDATE(),
              Eliminado      BIT NOT NULL DEFAULT 0
            )
        `);
        console.log('✅ Tabla ControlDiesel asegurada');

        // ── ConfigDiesel ───────────────────────────────────────────────────────
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='ConfigDiesel' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.ConfigDiesel (
              Id          INT IDENTITY(1,1) PRIMARY KEY,
              Clave       NVARCHAR(50) NOT NULL UNIQUE,
              Valor       NVARCHAR(200) NOT NULL,
              ActualizadoPor NVARCHAR(150) NULL,
              FechaUpdate DATETIME NOT NULL DEFAULT GETDATE()
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.ConfigDiesel WHERE Clave='PrecioDiesel')
            INSERT INTO dbo.ConfigDiesel (Clave, Valor) VALUES ('PrecioDiesel','0')
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.ConfigDiesel WHERE Clave='PrecioGasolina')
            INSERT INTO dbo.ConfigDiesel (Clave, Valor) VALUES ('PrecioGasolina','0')
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.ConfigDiesel WHERE Clave='PrecioUrea')
            INSERT INTO dbo.ConfigDiesel (Clave, Valor) VALUES ('PrecioUrea','0')
        `);
        // Migrar clave antigua si existe
        await pool.request().query(`
          IF EXISTS (SELECT 1 FROM dbo.ConfigDiesel WHERE Clave='PrecioLitro')
          BEGIN
            UPDATE dbo.ConfigDiesel SET Clave='PrecioDiesel'
              WHERE Clave='PrecioLitro' AND NOT EXISTS (SELECT 1 FROM dbo.ConfigDiesel WHERE Clave='PrecioDiesel')
            DELETE FROM dbo.ConfigDiesel WHERE Clave='PrecioLitro'
          END
        `);
        console.log('✅ Tabla ConfigDiesel asegurada');

        // ── Academia ──────────────────────────────────────────────────────────
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='AcademiaCursos' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.AcademiaCursos (
              CursoAcademiaId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(300) NOT NULL,
              Descripcion     NVARCHAR(MAX) NULL,
              Instructor      NVARCHAR(200) NULL,
              Modalidad       NVARCHAR(50) DEFAULT 'Presencial',
              Ubicacion       NVARCHAR(300) NULL,
              Capacidad       INT DEFAULT 25,
              Estado          NVARCHAR(30) DEFAULT 'Activo',
              PorcentajeMinAsistencia INT DEFAULT 75,
              CreadoPor       NVARCHAR(200) NULL,
              FechaCreacion   DATETIME DEFAULT GETDATE()
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='Generacion')
            ALTER TABLE dbo.AcademiaCursos ADD Generacion NVARCHAR(100) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='HorasPorSesion')
            ALTER TABLE dbo.AcademiaCursos ADD HorasPorSesion DECIMAL(5,1) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='Habilitado')
            ALTER TABLE dbo.AcademiaCursos ADD Habilitado BIT NOT NULL DEFAULT 1;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='TipoCurso')
            ALTER TABLE dbo.AcademiaCursos ADD TipoCurso NVARCHAR(50) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='ImagenURL')
            ALTER TABLE dbo.AcademiaCursos ADD ImagenURL NVARCHAR(500) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='Rama')
            ALTER TABLE dbo.AcademiaCursos ADD Rama NVARCHAR(100) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='Objetivo')
            ALTER TABLE dbo.AcademiaCursos ADD Objetivo NVARCHAR(MAX) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaCursos') AND name='Temario')
            ALTER TABLE dbo.AcademiaCursos ADD Temario NVARCHAR(MAX) NULL;

          -- Backfill TipoCurso desde el catálogo Cursos donde coincidan por nombre
          UPDATE ac SET ac.TipoCurso = c.TipoCurso
          FROM dbo.AcademiaCursos ac
          INNER JOIN dbo.Cursos c ON c.Nombre = ac.Nombre
          WHERE ac.TipoCurso IS NULL AND c.TipoCurso IS NOT NULL AND c.TipoCurso <> '';

          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='CatalogoCursos' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.CatalogoCursos (
              CatalogoCursoId INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(300) NOT NULL,
              Descripcion     NVARCHAR(MAX) NULL,
              Rama            NVARCHAR(100) NULL,
              Niveles         NVARCHAR(100) NULL,
              Temario         NVARCHAR(MAX) NULL,
              Modalidad       NVARCHAR(50) DEFAULT 'Presencial',
              Horas           DECIMAL(10,2) NULL,
              NumeroSesiones  INT NULL,
              TipoCurso       NVARCHAR(50) DEFAULT 'Interno',
              Habilitado      BIT NOT NULL DEFAULT 1,
              Orden           INT DEFAULT 0,
              FechaCreacion   DATETIME DEFAULT GETDATE()
            )

          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='CatalogoRamas' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.CatalogoRamas (
              RamaId          INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(100) NOT NULL,
              Descripcion     NVARCHAR(500) NULL,
              ImagenURL       NVARCHAR(500) NULL,
              Orden           INT DEFAULT 0,
              Habilitado      BIT NOT NULL DEFAULT 1
            )

          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='AcademiaSesiones' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.AcademiaSesiones (
              SesionId        INT IDENTITY(1,1) PRIMARY KEY,
              CursoAcademiaId INT NOT NULL REFERENCES AcademiaCursos(CursoAcademiaId),
              NumeroSesion    INT NOT NULL,
              Fecha           DATE NOT NULL,
              HoraInicio      NVARCHAR(10) NULL,
              HoraFin         NVARCHAR(10) NULL,
              Ubicacion       NVARCHAR(300) NULL,
              Estado          NVARCHAR(30) DEFAULT 'Programada'
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='AcademiaInscripciones' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.AcademiaInscripciones (
              InscripcionId   INT IDENTITY(1,1) PRIMARY KEY,
              CursoAcademiaId INT NOT NULL REFERENCES AcademiaCursos(CursoAcademiaId),
              NumeroEmpleado  NVARCHAR(50) NOT NULL,
              NombreCompleto  NVARCHAR(300) NOT NULL,
              Empresa         NVARCHAR(200) NULL,
              Correo          NVARCHAR(300) NULL,
              FechaInscripcion DATETIME DEFAULT GETDATE(),
              InscritoPor     NVARCHAR(200) NULL,
              Activo          BIT DEFAULT 1
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaInscripciones') AND name='Terminal')
            ALTER TABLE dbo.AcademiaInscripciones ADD Terminal NVARCHAR(200) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaInscripciones') AND name='Plaza')
            ALTER TABLE dbo.AcademiaInscripciones ADD Plaza NVARCHAR(200) NULL;
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaInscripciones') AND name='Area')
            ALTER TABLE dbo.AcademiaInscripciones ADD Area NVARCHAR(200) NULL;
        `);
        await pool.request().query(`
          ;WITH dupes AS (
            SELECT InscripcionId,
              ROW_NUMBER() OVER (PARTITION BY CursoAcademiaId, NumeroEmpleado ORDER BY InscripcionId) AS rn
            FROM AcademiaInscripciones WHERE Activo=1
          )
          UPDATE AcademiaInscripciones SET Activo=0
          WHERE InscripcionId IN (SELECT InscripcionId FROM dupes WHERE rn > 1);
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='AcademiaAsistencias' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.AcademiaAsistencias (
              AsistenciaId    INT IDENTITY(1,1) PRIMARY KEY,
              SesionId        INT NOT NULL REFERENCES AcademiaSesiones(SesionId),
              InscripcionId   INT NOT NULL REFERENCES AcademiaInscripciones(InscripcionId),
              FechaRegistro   DATETIME DEFAULT GETDATE(),
              MetodoRegistro  NVARCHAR(30) DEFAULT 'QR'
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.AcademiaAsistencias') AND name='Firma')
            ALTER TABLE dbo.AcademiaAsistencias ADD Firma NVARCHAR(200) NULL
        `);
        // Vista academia para rol academia (acceso completo — tabs filtrados en frontend)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.PermisosRol WHERE Rol='academia' AND Vista='academia')
            INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES ('academia','academia')
        `);
        // Vista academia para rol capacitacion (Inscripciones, Asistencias, Histórico — filtrado en frontend)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.PermisosRol WHERE Rol='capacitacion' AND Vista='academia')
            INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES ('capacitacion','academia')
        `);
        // Solicitudes de nuevos cursos al catálogo
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='SolicitudesCatalogoCursos' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.SolicitudesCatalogoCursos (
              SolicitudId           INT IDENTITY(1,1) PRIMARY KEY,
              Nombre                NVARCHAR(300) NOT NULL,
              Descripcion           NVARCHAR(500) NULL,
              TipoCurso             NVARCHAR(50)  NULL,
              Horas                 DECIMAL(10,2) NULL,
              Costo                 DECIMAL(18,2) NULL,
              DuracionDefaultDias   INT           NULL,
              Justificacion         NVARCHAR(1000) NULL,
              Estado                NVARCHAR(30)  NOT NULL DEFAULT 'Pendiente',
              SolicitadoPor         NVARCHAR(200) NULL,
              FechaSolicitud        DATETIME      DEFAULT GETDATE(),
              ResueltoPor           NVARCHAR(200) NULL,
              FechaResolucion       DATETIME      NULL,
              Comentario            NVARCHAR(500) NULL
            )
        `);
        // Columnas nuevas para solicitudes de catálogo
        const colsSolicitudes = [
          { name: 'Modalidad',        type: 'NVARCHAR(50)  NULL' },
          { name: 'FechaTentativa',    type: 'DATE          NULL' },
          { name: 'NombreComercial',   type: 'NVARCHAR(300) NULL' },
          { name: 'RazonSocial',       type: 'NVARCHAR(300) NULL' },
          { name: 'RequiereConstancia',type: 'BIT           NOT NULL DEFAULT 0' },
          { name: 'RequiereDC3',       type: 'BIT           NOT NULL DEFAULT 0' },
        ];
        for (const c of colsSolicitudes) {
          await pool.request().query(`
            IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.SolicitudesCatalogoCursos') AND name='${c.name}')
              ALTER TABLE dbo.SolicitudesCatalogoCursos ADD ${c.name} ${c.type};
          `);
        }
        console.log('✅ Tablas Academia aseguradas');

        // ── Formularios ──────────────────────────────────────────────────────────
        await pool.request().query(`
          IF OBJECT_ID('dbo.Formularios','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Formularios (
              FormularioId      INT IDENTITY(1,1) PRIMARY KEY,
              Nombre            NVARCHAR(200) NOT NULL,
              Descripcion       NVARCHAR(500) NULL,
              Activo            BIT           NOT NULL DEFAULT 0,
              FechaCreacion     DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME(),
              FechaActualizacion DATETIME2    NULL
            );
          END

          IF OBJECT_ID('dbo.FormSecciones','U') IS NULL
          BEGIN
            CREATE TABLE dbo.FormSecciones (
              SeccionId     INT IDENTITY(1,1) PRIMARY KEY,
              FormularioId  INT           NOT NULL,
              Titulo        NVARCHAR(200) NOT NULL DEFAULT '',
              Orden         INT           NOT NULL DEFAULT 0
            );
          END

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.FormSecciones') AND name='Instrucciones')
            ALTER TABLE dbo.FormSecciones ADD Instrucciones NVARCHAR(1000) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.Formularios') AND name='VisibleEnApp')
            ALTER TABLE dbo.Formularios ADD VisibleEnApp BIT NOT NULL DEFAULT 1;

          IF OBJECT_ID('dbo.Portales','U') IS NULL
          BEGIN
            CREATE TABLE dbo.Portales (
              PortalId      INT IDENTITY(1,1) PRIMARY KEY,
              Nombre        NVARCHAR(200) NOT NULL,
              Slug          NVARCHAR(100) NOT NULL UNIQUE,
              Descripcion   NVARCHAR(500) NULL,
              Activo        BIT NOT NULL DEFAULT 1,
              FechaCreacion DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.PortalFormularios','U') IS NULL
          BEGIN
            CREATE TABLE dbo.PortalFormularios (
              PortalFormularioId INT IDENTITY(1,1) PRIMARY KEY,
              PortalId           INT NOT NULL,
              FormularioId       INT NOT NULL
            );
          END

          IF OBJECT_ID('dbo.PortalCalendario','U') IS NULL
          BEGIN
            CREATE TABLE dbo.PortalCalendario (
              CalendarioId    INT IDENTITY(1,1) PRIMARY KEY,
              PortalId        INT NOT NULL,
              FormularioId    INT NOT NULL,
              SemanaInicio    INT NOT NULL,
              DiasActiva      INT NOT NULL DEFAULT 7,
              Perfil          NVARCHAR(200) NULL,
              Orden           INT NOT NULL DEFAULT 0
            );
          END

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.PortalCalendario') AND name='Perfil')
            ALTER TABLE dbo.PortalCalendario ADD Perfil NVARCHAR(200) NULL;

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.PortalCalendario') AND name='Empresa')
            ALTER TABLE dbo.PortalCalendario ADD Empresa NVARCHAR(100) NULL;

          IF OBJECT_ID('dbo.FormPreguntas','U') IS NULL
          BEGIN
            CREATE TABLE dbo.FormPreguntas (
              PreguntaId     INT IDENTITY(1,1) PRIMARY KEY,
              SeccionId      INT           NOT NULL,
              Texto          NVARCHAR(500) NOT NULL,
              TipoRespuesta  NVARCHAR(50)  NOT NULL DEFAULT 'si_no_na',
              Requerida      BIT           NOT NULL DEFAULT 0,
              Orden          INT           NOT NULL DEFAULT 0
            );
          END

          IF OBJECT_ID('dbo.FormOpciones','U') IS NULL
          BEGIN
            CREATE TABLE dbo.FormOpciones (
              OpcionId   INT IDENTITY(1,1) PRIMARY KEY,
              PreguntaId INT           NOT NULL,
              Texto      NVARCHAR(200) NOT NULL,
              Orden      INT           NOT NULL DEFAULT 0
            );
          END

          IF OBJECT_ID('dbo.FormRespuestas','U') IS NULL
          BEGIN
            CREATE TABLE dbo.FormRespuestas (
              RespuestaId    INT IDENTITY(1,1) PRIMARY KEY,
              FormularioId   INT           NOT NULL,
              OperadorNombre NVARCHAR(200) NOT NULL,
              FechaEnvio     DATETIME2     NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.FormRespuestaValores','U') IS NULL
          BEGIN
            CREATE TABLE dbo.FormRespuestaValores (
              ValorId     INT IDENTITY(1,1) PRIMARY KEY,
              RespuestaId INT           NOT NULL,
              PreguntaId  INT           NOT NULL,
              Valor       NVARCHAR(MAX) NULL
            );
          END
        `);
        console.log('✅ Tablas Formularios aseguradas');

        // ── Tablas 5S ──────────────────────────────────────────────────────
        await pool.request().query(`
          IF OBJECT_ID('dbo.CincoS_Proyectos','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Proyectos (
              ProyectoId      INT IDENTITY(1,1) PRIMARY KEY,
              Empresa         NVARCHAR(250) NOT NULL,
              Gerente         NVARCHAR(250) NULL,
              Encargado       NVARCHAR(250) NULL,
              Activo          BIT NOT NULL DEFAULT 1,
              FechaCreacion   DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
            );
          END

          IF OBJECT_ID('dbo.CincoS_Terminales','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Terminales (
              TerminalId  INT IDENTITY(1,1) PRIMARY KEY,
              ProyectoId  INT NOT NULL,
              Nombre      NVARCHAR(250) NOT NULL,
              Activo      BIT NOT NULL DEFAULT 1,
              FOREIGN KEY (ProyectoId) REFERENCES dbo.CincoS_Proyectos(ProyectoId)
            );
          END

          IF OBJECT_ID('dbo.CincoS_Areas','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Areas (
              AreaId      INT IDENTITY(1,1) PRIMARY KEY,
              TerminalId  INT NOT NULL,
              Nombre      NVARCHAR(250) NOT NULL,
              Champion    NVARCHAR(250) NULL,
              Activo      BIT NOT NULL DEFAULT 1,
              FOREIGN KEY (TerminalId) REFERENCES dbo.CincoS_Terminales(TerminalId)
            );
          END

          IF OBJECT_ID('dbo.CincoS_Elementos','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Elementos (
              ElementoId        INT IDENTITY(1,1) PRIMARY KEY,
              AreaId            INT NOT NULL,
              Nombre            NVARCHAR(250) NOT NULL,
              Foto              NVARCHAR(500) NULL,
              Cantidad          INT NOT NULL DEFAULT 1,
              Clasificacion     VARCHAR(20) NOT NULL,
              FrecuenciaUso     VARCHAR(20) NOT NULL,
              Estado            VARCHAR(30) NOT NULL,
              AccionRecomendada VARCHAR(30) NULL,
              FechaRegistro     DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              RegistradoPor     NVARCHAR(250) NULL,
              FOREIGN KEY (AreaId) REFERENCES dbo.CincoS_Areas(AreaId)
            );
          END

          IF OBJECT_ID('dbo.CincoS_Acciones','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Acciones (
              AccionId          INT IDENTITY(1,1) PRIMARY KEY,
              ElementoId        INT NOT NULL,
              Tipo              VARCHAR(20) NOT NULL,
              Descripcion       NVARCHAR(500) NULL,
              Responsable       NVARCHAR(250) NULL,
              FechaCompromiso   DATE NULL,
              Estatus           VARCHAR(20) NOT NULL DEFAULT 'pendiente',
              FechaCompletado   DATETIME2 NULL,
              Notas             NVARCHAR(500) NULL,
              FOREIGN KEY (ElementoId) REFERENCES dbo.CincoS_Elementos(ElementoId)
            );
          END

          -- Tabla de notificaciones 5S
          IF OBJECT_ID('dbo.CincoS_Notificaciones','U') IS NULL
          BEGIN
            CREATE TABLE dbo.CincoS_Notificaciones (
              NotificacionId  INT IDENTITY(1,1) PRIMARY KEY,
              UsuarioId       INT NOT NULL,
              AccionId        INT NULL,
              Titulo          NVARCHAR(250) NOT NULL,
              Mensaje         NVARCHAR(500) NOT NULL,
              Leida           BIT NOT NULL DEFAULT 0,
              FechaCreacion   DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
              FOREIGN KEY (AccionId) REFERENCES dbo.CincoS_Acciones(AccionId)
            );
          END

          -- Migración: AccionManual en CincoS_Elementos
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.CincoS_Elementos') AND name='AccionManual')
            ALTER TABLE dbo.CincoS_Elementos ADD AccionManual VARCHAR(30) NULL

          -- Migración: AccionRealizada en CincoS_Acciones
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.CincoS_Acciones') AND name='AccionRealizada')
            ALTER TABLE dbo.CincoS_Acciones ADD AccionRealizada NVARCHAR(500) NULL
        `);
        console.log('✅ Tablas 5S aseguradas');

        // ─── Dormitorios ───────────────────────────────────────────────────
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='Dormitorios' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.Dormitorios (
              DormitorioId    INT IDENTITY(1,1) PRIMARY KEY,
              Codigo          NVARCHAR(20) NOT NULL,
              Planta          NVARCHAR(20) NOT NULL,
              Tipo            NVARCHAR(10) NOT NULL,
              Capacidad       INT NOT NULL DEFAULT 2,
              Estado          NVARCHAR(20) NOT NULL DEFAULT 'Disponible',
              Notas           NVARCHAR(500) NULL
            )

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('Dormitorios') AND name='PosX')
            ALTER TABLE dbo.Dormitorios ADD PosX FLOAT NULL, PosY FLOAT NULL

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('Dormitorios') AND name='SizeW')
            ALTER TABLE dbo.Dormitorios ADD SizeW FLOAT NULL, SizeH FLOAT NULL

          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='DormitorioPlanos' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.DormitorioPlanos (
              PlanoId         INT IDENTITY(1,1) PRIMARY KEY,
              Planta          NVARCHAR(20) NOT NULL UNIQUE,
              ImagenBase64    NVARCHAR(MAX) NOT NULL,
              FechaActualizado DATETIME NOT NULL DEFAULT GETDATE()
            )

          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='DormitorioOcupantes' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.DormitorioOcupantes (
              OcupanteId      INT IDENTITY(1,1) PRIMARY KEY,
              DormitorioId    INT NOT NULL REFERENCES Dormitorios(DormitorioId),
              Matricula       NVARCHAR(50) NOT NULL,
              NombreCompleto  NVARCHAR(200) NOT NULL,
              Empresa         NVARCHAR(100) NULL,
              FechaCheckIn    DATETIME NOT NULL DEFAULT GETDATE(),
              FechaCheckOut   DATETIME NULL,
              Activo          BIT NOT NULL DEFAULT 1
            )

          -- Planes de estancia
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='PlanesEstancia' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.PlanesEstancia (
              PlanEstanciaId  INT IDENTITY(1,1) PRIMARY KEY,
              Nombre          NVARCHAR(100) NOT NULL,
              DuracionSemanas INT NOT NULL DEFAULT 0,
              DuracionDias    INT NOT NULL DEFAULT 0,
              Activo          BIT NOT NULL DEFAULT 1
            )

          -- Columnas de estancia en ocupantes
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='PlanEstanciaId')
            ALTER TABLE dbo.DormitorioOcupantes ADD PlanEstanciaId INT NULL

          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='FechaFinEstancia')
            ALTER TABLE dbo.DormitorioOcupantes ADD FechaFinEstancia DATETIME NULL

          -- Cama asignada
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='Cama')
            ALTER TABLE dbo.DormitorioOcupantes ADD Cama INT NULL

          -- Observaciones check-in
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='Observaciones')
            ALTER TABLE dbo.DormitorioOcupantes ADD Observaciones NVARCHAR(500) NULL

          -- Campos de inspección check-out
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='ResponsableSalida')
            ALTER TABLE dbo.DormitorioOcupantes ADD
              ResponsableSalida NVARCHAR(200) NULL,
              InspeccionCama NVARCHAR(50) NULL,
              InspeccionMuebles NVARCHAR(50) NULL,
              InspeccionInfraestructura NVARCHAR(50) NULL,
              SinPertenencias BIT NULL,
              LimpiezaFinalizada BIT NULL,
              ObservacionesSalida NVARCHAR(500) NULL

          -- Kit de ropa de cama
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='RopaCamaKit' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.RopaCamaKit (
              KitId           INT IDENTITY(1,1) PRIMARY KEY,
              OcupanteId      INT NOT NULL REFERENCES DormitorioOcupantes(OcupanteId),
              Pieza           NVARCHAR(100) NOT NULL,
              CantidadEntregada INT NOT NULL DEFAULT 1,
              CantidadDevuelta  INT NULL
            )
        `);

        // Firmas digitales check-in / check-out
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='FirmaCheckin')
            ALTER TABLE dbo.DormitorioOcupantes ADD FirmaCheckin NVARCHAR(MAX) NULL
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('DormitorioOcupantes') AND name='FirmaCheckout')
            ALTER TABLE dbo.DormitorioOcupantes ADD FirmaCheckout NVARCHAR(MAX) NULL
        `);

        // Migración DuracionDias (batch separado para evitar error de compilación)
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('PlanesEstancia') AND name='DuracionDias')
            ALTER TABLE dbo.PlanesEstancia ADD DuracionDias INT NOT NULL DEFAULT 0
        `);
        // Actualizar planes existentes que tengan DuracionDias=0 pero DuracionSemanas>0
        await pool.request().query(`
          UPDATE PlanesEstancia SET DuracionDias = DuracionSemanas * 7
          WHERE DuracionDias = 0 AND DuracionSemanas > 0
        `);

        // Verificar numeración correcta: Baja H-01..H-20 (20), Alta H-21..H-46 (26)
        const { recordset: countBH } = await pool.request().query(`SELECT COUNT(*) AS c FROM Dormitorios WHERE Planta='Baja' AND Tipo='Hombres'`);
        const { recordset: countAH } = await pool.request().query(`SELECT COUNT(*) AS c FROM Dormitorios WHERE Planta='Alta'`);
        const { recordset: checkH21 } = await pool.request().query(`SELECT COUNT(*) AS c FROM Dormitorios WHERE Codigo='DR-H-21'`);
        if ((countBH[0].c > 0 && countBH[0].c !== 20) || (countAH[0].c > 0 && countAH[0].c !== 26) || (countAH[0].c > 0 && checkH21[0].c === 0)) {
          await pool.request().query(`DELETE FROM DormitorioOcupantes`);
          await pool.request().query(`DELETE FROM Dormitorios`);
          console.log('🔄 Re-seeding dormitorios (Baja H-01..H-20, Alta H-21..H-46)...');
        }
        // Programa de limpieza
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='LimpiezaPersonal' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.LimpiezaPersonal (
              PersonalId    INT IDENTITY(1,1) PRIMARY KEY,
              Nombre        NVARCHAR(200) NOT NULL,
              Turno         NVARCHAR(20) NOT NULL DEFAULT 'Matutino',
              Activo        BIT NOT NULL DEFAULT 1
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='LimpiezaTareas' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.LimpiezaTareas (
              TareaId           INT IDENTITY(1,1) PRIMARY KEY,
              DormitorioId      INT NOT NULL REFERENCES Dormitorios(DormitorioId),
              Tipo              NVARCHAR(20) NOT NULL DEFAULT 'Diaria',
              FechaProgramada   DATE NOT NULL,
              PersonalAsignadoId INT NULL REFERENCES LimpiezaPersonal(PersonalId),
              Estado            NVARCHAR(20) NOT NULL DEFAULT 'Pendiente',
              Prioridad         NVARCHAR(20) NOT NULL DEFAULT 'Normal',
              HoraInicio        TIME NULL,
              HoraFin           TIME NULL,
              Observaciones     NVARCHAR(500) NULL,
              CreadoEn          DATETIME NOT NULL DEFAULT GETDATE()
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name='LimpiezaConfig' AND schema_id=SCHEMA_ID('dbo'))
            CREATE TABLE dbo.LimpiezaConfig (
              ConfigId          INT IDENTITY(1,1) PRIMARY KEY,
              FrecuenciaDiaria  INT NOT NULL DEFAULT 1,
              DiaProfunda       INT NOT NULL DEFAULT 6,
              AutoAsignar       BIT NOT NULL DEFAULT 1
            )
        `);
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM LimpiezaConfig)
            INSERT INTO LimpiezaConfig (FrecuenciaDiaria, DiaProfunda, AutoAsignar) VALUES (1, 6, 1)
        `);
        // Vincular personal de limpieza con usuarios del sistema
        await pool.request().query(`
          IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('LimpiezaPersonal') AND name='UsuarioId')
            ALTER TABLE dbo.LimpiezaPersonal ADD UsuarioId INT NULL
        `);
        console.log('✅ Tablas Dormitorios y Limpieza aseguradas');

      } catch (e) {
        console.log("❌ Error asegurando tablas:", e);
      }
    })();
  })
  .catch((err) => console.log("❌ Error SQL:", err));

// ─── Email helpers ────────────────────────────────────────────────────────────
const GMAIL_USER = process.env.GMAIL_USER || "";
const GMAIL_APP_PASS = process.env.GMAIL_APP_PASS || "";

const mailTransporter = nodemailer.createTransport({
  service: "gmail",
  auth: { user: GMAIL_USER, pass: GMAIL_APP_PASS },
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  socketTimeout: 15000,
});

if (GMAIL_USER && GMAIL_APP_PASS) {
  console.log("✅ Gmail SMTP configurado — correos habilitados");
} else {
  console.log("⚠️ GMAIL_USER/GMAIL_APP_PASS no configurado — correos deshabilitados");
}

async function sendMail(to, subject, html) {
  if (!to || !to.length) return;
  if (!GMAIL_USER || !GMAIL_APP_PASS) {
    console.log(`⚠️ Email no enviado: ${subject}`);
    return;
  }
  try {
    const toStr = Array.isArray(to) ? to.join(",") : to;
    await mailTransporter.sendMail({
      from: `"Sistema UDAT" <${GMAIL_USER}>`,
      to: toStr,
      subject,
      html,
    });
    console.log(`✅ Email enviado (Gmail) a: ${toStr}`);
  } catch (e) {
    console.log("⚠️ Error Gmail SMTP:", e.message);
  }
}

function generarICS(sesiones, cursoNombre, instructor, ubicacion) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//UDAT//Academia//ES',
    'METHOD:REQUEST',
    'CALSCALE:GREGORIAN',
  ];
  for (const s of sesiones) {
    const fecha = s.Fecha ? s.Fecha.toISOString ? s.Fecha.toISOString().slice(0,10) : String(s.Fecha).slice(0,10) : '';
    if (!fecha) continue;
    const ymd = fecha.replace(/-/g, '');
    const hi = (s.HoraInicio || '09:00').replace(':', '');
    const hf = (s.HoraFin || '10:00').replace(':', '');
    const dtStart = `${ymd}T${hi.padEnd(4,'0')}00`;
    const dtEnd = `${ymd}T${hf.padEnd(4,'0')}00`;
    const uid = `academia-s${s.SesionId}@udat.com.mx`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      `DTSTART;TZID=America/Mexico_City:${dtStart}`,
      `DTEND;TZID=America/Mexico_City:${dtEnd}`,
      `SUMMARY:${cursoNombre} — Sesión ${s.NumeroSesion}`,
      `DESCRIPTION:Instructor: ${instructor || 'Por definir'}\\nSesión ${s.NumeroSesion} de ${sesiones.length}`,
      `LOCATION:${(s.Ubicacion || ubicacion || '').replace(/,/g, '\\,')}`,
      'STATUS:CONFIRMED',
      `ORGANIZER;CN=Sistema UDAT:mailto:${GMAIL_USER}`,
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

async function enviarInvitacionCurso(correo, cursoNombre, generacion, sesiones, instructor, ubicacion) {
  if (!correo || !GMAIL_USER || !GMAIL_APP_PASS) return;
  try {
    const icsContent = generarICS(sesiones, cursoNombre, instructor, ubicacion);
    const titulo = generacion ? `${cursoNombre} — ${generacion}` : cursoNombre;
    const sesionesHtml = sesiones.map(s => {
      const fecha = s.Fecha ? (s.Fecha.toISOString ? s.Fecha.toISOString().slice(0,10) : String(s.Fecha).slice(0,10)) : '';
      return `<li>Sesión ${s.NumeroSesion}: <strong>${fecha}</strong> ${s.HoraInicio || ''} - ${s.HoraFin || ''}</li>`;
    }).join('');
    await mailTransporter.sendMail({
      from: `"Academia UDAT" <${GMAIL_USER}>`,
      to: correo,
      subject: `Inscripción al curso: ${titulo}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px">
          <h2 style="color:#1e3a5f">Has sido inscrito al curso</h2>
          <h3 style="margin:4px 0">${titulo}</h3>
          <p><strong>Instructor:</strong> ${instructor || 'Por definir'}</p>
          <p><strong>Ubicación:</strong> ${ubicacion || 'Por definir'}</p>
          <p><strong>Sesiones programadas:</strong></p>
          <ul>${sesionesHtml || '<li>Sin sesiones programadas aún</li>'}</ul>
          <p style="color:#6b7280;font-size:13px">Las sesiones se han agregado a tu calendario automáticamente. Si no las ves, abre el archivo adjunto .ics.</p>
          <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
          <p style="font-size:11px;color:#9ca3af">Este correo fue enviado desde el Sistema UDAT — Academia</p>
        </div>
      `,
      icalEvent: {
        filename: 'invitacion.ics',
        method: 'REQUEST',
        content: icsContent
      }
    });
    console.log(`✅ Invitación calendario enviada a: ${correo} — ${cursoNombre}`);
  } catch (e) {
    console.log(`⚠️ Error enviando invitación calendario a ${correo}:`, e.message);
  }
}

async function getEmailsDeRol(rol) {
  if (!pool) return [];
  try {
    const r = await pool.request()
      .input("rol", sql.NVarChar(50), rol)
      .query("SELECT DISTINCT Correo FROM dbo.Usuarios WHERE (Rol=@rol OR Rol='admin') AND Activo=1");
    return r.recordset.map((u) => u.Correo);
  } catch { return []; }
}

function emailOrdenCreada(folio, proveedor, total) {
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:#1e3a5f">Nueva Orden de Compra — Requiere Autorización</h2>
      <p>Se ha creado una nueva orden de compra que requiere su autorización:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr style="background:#f3f4f6"><td style="padding:8px;font-weight:bold">Proveedor</td><td style="padding:8px">${proveedor}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Total</td><td style="padding:8px">$${Number(total).toFixed(2)}</td></tr>
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ingresar al sistema para autorizar
      </a>
    </div>`;
}

function emailPasoAprobado(folio, proveedor, total, paso) {
  const label = paso === 1 ? "Administración" : "Secretaría Académica";
  const next  = paso === 1 ? "Secretaría Académica" : null;
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:#1e3a5f">Orden ${folio} aprobada por ${label}</h2>
      ${next ? `<p>La orden requiere ahora la autorización de <strong>${next}</strong>.</p>` : "<p>La orden ha sido <strong>completamente aprobada</strong>.</p>"}
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr style="background:#f3f4f6"><td style="padding:8px;font-weight:bold">Proveedor</td><td style="padding:8px">${proveedor}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Total</td><td style="padding:8px">$${Number(total).toFixed(2)}</td></tr>
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ingresar al sistema
      </a>
    </div>`;
}

async function getEmailsPorRoles(roles) {
  if (!pool || !roles.length) return [];
  try {
    const placeholders = roles.map((_, i) => `@r${i}`).join(',');
    const req = pool.request();
    roles.forEach((rol, i) => req.input(`r${i}`, sql.NVarChar(50), rol));
    const r = await req.query(`SELECT DISTINCT Correo FROM dbo.Usuarios WHERE Rol IN (${placeholders}) AND Activo=1 AND Correo IS NOT NULL AND Correo != ''`);
    return r.recordset.map(u => u.Correo).filter(Boolean);
  } catch { return []; }
}

function emailOMCreada(folio, equipo, departamento, razon, solicitante) {
  const razonLabel = { correctivo: 'Mantenimiento Correctivo', preventivo: 'Mantenimiento Preventivo', predictivo: 'Mantenimiento Predictivo', programado: 'Mantenimiento Programado' };
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#1e3a5f;padding:16px 20px;border-radius:6px 6px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">Nueva Orden de Mantenimiento</h2>
      </div>
      <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 6px 6px">
        <p style="margin:0 0 16px;color:#374151">Se ha registrado una nueva orden de mantenimiento que requiere atención:</p>
        <table style="width:100%;border-collapse:collapse;margin:0 0 20px">
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6;width:42%">Folio</td><td style="padding:8px 10px;background:#f3f4f6">${folio}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Equipo / Área</td><td style="padding:8px 10px">${equipo || '-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Departamento</td><td style="padding:8px 10px;background:#f3f4f6">${departamento || '-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Tipo de mantenimiento</td><td style="padding:8px 10px">${razonLabel[razon] || razon || '-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Solicitante</td><td style="padding:8px 10px;background:#f3f4f6">${solicitante || '-'}</td></tr>
        </table>
        <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px;font-weight:bold">Ver en el sistema</a>
      </div>
    </div>`;
}

function emailOMCompletada(folio, equipo, tecnico, tipoFalla, descripcion, materiales) {
  const matsHtml = materiales && materiales.length
    ? `<table style="width:100%;border-collapse:collapse;margin:8px 0 16px">
        <tr style="background:#1e3a5f"><th style="padding:6px 10px;text-align:left;color:#fff">Refacción / Material</th><th style="padding:6px 10px;text-align:center;color:#fff">Cantidad</th></tr>
        ${materiales.map((m, i) => `<tr style="background:${i%2===0?'#fff':'#f3f4f6'}"><td style="padding:6px 10px">${m.material||''}</td><td style="padding:6px 10px;text-align:center">${m.cantidad||''}</td></tr>`).join('')}
      </table>`
    : '<p style="color:#6b7280;font-size:13px;margin:0 0 16px">Sin materiales registrados.</p>';
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#15803d;padding:16px 20px;border-radius:6px 6px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">✓ Orden de Mantenimiento Completada</h2>
      </div>
      <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 6px 6px">
        <table style="width:100%;border-collapse:collapse;margin:0 0 20px">
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6;width:42%">Folio</td><td style="padding:8px 10px;background:#f3f4f6">${folio}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Equipo / Área</td><td style="padding:8px 10px">${equipo || '-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Técnico responsable</td><td style="padding:8px 10px;background:#f3f4f6">${tecnico || '-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Tipo de falla</td><td style="padding:8px 10px">${tipoFalla || '-'}</td></tr>
        </table>
        ${descripcion ? `<div style="margin:0 0 16px"><p style="font-weight:bold;margin:0 0 6px;color:#374151">Descripción del trabajo realizado:</p><p style="margin:0;padding:10px 14px;background:#f3f4f6;border-radius:4px;color:#374151;line-height:1.6">${descripcion}</p></div>` : ''}
        <p style="font-weight:bold;margin:0 0 8px;color:#374151">Materiales utilizados:</p>
        ${matsHtml}
        <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px;font-weight:bold">Ver en el sistema</a>
      </div>
    </div>`;
}

async function getEmailDeUsuario(nombre) {
  if (!pool || !nombre) return [];
  try {
    const r = await pool.request()
      .input("nombre", sql.NVarChar(200), nombre)
      .query("SELECT Correo FROM dbo.Usuarios WHERE Nombre=@nombre AND Activo=1");
    return r.recordset.map(u => u.Correo).filter(Boolean);
  } catch { return []; }
}

function emailCotizacionPendiente(folio, cliente, curso, total, creadoPor) {
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:#1e3a5f">Nueva Cotización — Pendiente de Aprobación</h2>
      <p>Se ha generado una cotización que requiere su autorización:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Cliente</td><td style="padding:8px">${cliente || '-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Curso</td><td style="padding:8px">${curso || '-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Total con ganancia</td><td style="padding:8px">$${Number(total || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Creado por</td><td style="padding:8px">${creadoPor || '-'}</td></tr>
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ingresar al sistema para autorizar
      </a>
    </div>`;
}

function emailOCConfirmacion(folio, proveedor, total) {
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:#1e3a5f">Orden de Compra Registrada</h2>
      <p>Tu orden de compra ha sido registrada exitosamente y está <strong>pendiente de aprobación</strong>.</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Proveedor</td><td style="padding:8px">${proveedor}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Total</td><td style="padding:8px">$${Number(total).toFixed(2)}</td></tr>
      </table>
      <p style="color:#6b7280;font-size:13px">Recibirás una notificación cuando sea aprobada o rechazada.</p>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ver en el sistema
      </a>
    </div>`;
}

function emailOCResultado(folio, proveedor, total, aprobada, aprobador, motivo) {
  const color = aprobada ? '#15803d' : '#b91c1c';
  const bg    = aprobada ? '#f0fdf4' : '#fef2f2';
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:${color}">Orden ${folio} — ${aprobada ? 'Aprobada' : 'Rechazada'}</h2>
      <div style="background:${bg};border-radius:8px;padding:16px;margin-bottom:16px">
        <p style="margin:0;color:${color};font-weight:600">
          ${aprobada ? '✅ Tu orden de compra ha sido completamente aprobada.' : '❌ Tu orden de compra ha sido rechazada.'}
        </p>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Proveedor</td><td style="padding:8px">${proveedor}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Total</td><td style="padding:8px">$${Number(total).toFixed(2)}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Revisado por</td><td style="padding:8px">${aprobador || '-'}</td></tr>
        ${motivo ? `<tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Motivo de rechazo</td><td style="padding:8px">${motivo}</td></tr>` : ''}
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ver en el sistema
      </a>
    </div>`;
}

function emailCotizacionConfirmacion(folio, total, creadoPor) {
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:#1e3a5f">Cotización Registrada</h2>
      <p>Tu cotización ha sido registrada y está <strong>pendiente de aprobación</strong> por el autorizador.</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Creado por</td><td style="padding:8px">${creadoPor || '-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Total con ganancia</td><td style="padding:8px">$${Number(total || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}</td></tr>
      </table>
      <p style="color:#6b7280;font-size:13px">Recibirás una notificación cuando sea aprobada o rechazada.</p>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ver en el sistema
      </a>
    </div>`;
}

function emailCotizacionResuelta(folio, cliente, curso, total, estado, comentarios, aprobadoPor) {
  const aprobada = estado === 'Aprobada';
  const color = aprobada ? '#15803d' : '#b91c1c';
  const bg    = aprobada ? '#f0fdf4' : '#fef2f2';
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:${color}">Cotización ${folio} — ${estado}</h2>
      <div style="background:${bg};border-radius:8px;padding:16px;margin-bottom:16px">
        <p style="margin:0;color:${color};font-weight:600">
          ${aprobada ? '✅ Tu cotización ha sido aprobada.' : '❌ Tu cotización ha sido rechazada.'}
        </p>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Cliente</td><td style="padding:8px">${cliente || '-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Curso</td><td style="padding:8px">${curso || '-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Total</td><td style="padding:8px">$${Number(total || 0).toLocaleString('es-MX', { minimumFractionDigits: 2 })}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Revisado por</td><td style="padding:8px">${aprobadoPor || '-'}</td></tr>
        ${comentarios ? `<tr><td style="padding:8px;font-weight:bold">Comentarios</td><td style="padding:8px">${comentarios}</td></tr>` : ''}
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">
        Ver en el sistema
      </a>
    </div>`;
}

function emailIncidenciaSeguridad(rondinFolio, punto, area, severidad, descripcion, guardia) {
  const colores = { critica: '#b91c1c', alta: '#d97706', media: '#2563eb', baja: '#15803d' };
  const color = colores[severidad] || '#374151';
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <div style="background:${color};padding:16px 20px;border-radius:6px 6px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">⚠️ Incidencia de Seguridad — ${(severidad||'').toUpperCase()}</h2>
      </div>
      <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 6px 6px">
        <table style="width:100%;border-collapse:collapse;margin:0 0 16px">
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6;width:40%">Rondín</td><td style="padding:8px 10px;background:#f3f4f6">${rondinFolio||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Punto de revisión</td><td style="padding:8px 10px">${punto||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Área</td><td style="padding:8px 10px;background:#f3f4f6">${area||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Severidad</td><td style="padding:8px 10px;color:${color};font-weight:bold">${severidad||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Registrado por</td><td style="padding:8px 10px;background:#f3f4f6">${guardia||'-'}</td></tr>
        </table>
        ${descripcion?`<p style="margin:0 0 8px;font-weight:bold">Descripción:</p><p style="margin:0 0 16px;padding:10px 14px;background:#f3f4f6;border-radius:4px;line-height:1.6">${descripcion}</p>`:''}
        <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px;font-weight:bold">Ver en el sistema</a>
      </div>
    </div>`;
}

function emailSolicitudVehiculo(folio, vehiculo, destino, motivo, fechaSalida, horaSalida, solicitante) {
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <div style="background:#1e3a5f;padding:16px 20px;border-radius:6px 6px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">Nueva Solicitud de Vehículo — ${folio}</h2>
      </div>
      <div style="border:1px solid #e5e7eb;border-top:none;padding:20px;border-radius:0 0 6px 6px">
        <table style="width:100%;border-collapse:collapse;margin:0 0 20px">
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6;width:40%">Folio</td><td style="padding:8px 10px;background:#f3f4f6">${folio}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Solicitante</td><td style="padding:8px 10px">${solicitante||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Vehículo</td><td style="padding:8px 10px;background:#f3f4f6">${vehiculo||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Destino</td><td style="padding:8px 10px">${destino||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold;background:#f3f4f6">Motivo</td><td style="padding:8px 10px;background:#f3f4f6">${motivo||'-'}</td></tr>
          <tr><td style="padding:8px 10px;font-weight:bold">Salida estimada</td><td style="padding:8px 10px">${fechaSalida||'-'} ${horaSalida||''}</td></tr>
        </table>
        <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px;font-weight:bold">Autorizar en el sistema</a>
      </div>
    </div>`;
}

function emailVehiculoResuelto(folio, vehiculo, destino, estado, motivo) {
  const aprobada = estado === 'autorizada';
  const color = aprobada ? '#15803d' : '#b91c1c';
  const bg    = aprobada ? '#f0fdf4' : '#fef2f2';
  return `
    <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
      <h2 style="color:${color}">Solicitud ${folio} — ${aprobada ? 'Autorizada' : 'Rechazada'}</h2>
      <div style="background:${bg};border-radius:8px;padding:16px;margin-bottom:16px">
        <p style="margin:0;color:${color};font-weight:600">${aprobada ? '✅ Tu solicitud de vehículo ha sido autorizada.' : '❌ Tu solicitud de vehículo fue rechazada.'}</p>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Folio</td><td style="padding:8px">${folio}</td></tr>
        <tr><td style="padding:8px;font-weight:bold">Vehículo</td><td style="padding:8px">${vehiculo||'-'}</td></tr>
        <tr><td style="padding:8px;font-weight:bold;background:#f3f4f6">Destino</td><td style="padding:8px;background:#f3f4f6">${destino||'-'}</td></tr>
        ${motivo?`<tr><td style="padding:8px;font-weight:bold">Motivo de rechazo</td><td style="padding:8px">${motivo}</td></tr>`:''}
      </table>
      <a href="${APP_URL}" style="display:inline-block;padding:12px 24px;background:#1e3a5f;color:white;text-decoration:none;border-radius:6px">Ver en el sistema</a>
    </div>`;
}

// Helpers
const ensurePool = (res) => {
  if (!pool) { res.status(500).send("No hay conexión SQL"); return false; }
  return true;
};

const buildSqlParams = (request, data) => {
  Object.entries(data).forEach(([key, value], index) => {
    request.input(`p${index}`, value);
  });
};

const insertCatalogItem = async (table, data) => {
  const fields = Object.keys(data);
  const columns = fields.map((field) => `[${field}]`).join(", ");
  const values = fields.map((_, index) => `@p${index}`).join(", ");
  const request = pool.request();
  buildSqlParams(request, data);
  return request.query(`INSERT INTO ${table} (${columns}) VALUES (${values}); SELECT SCOPE_IDENTITY() AS id;`);
};

const updateCatalogItem = async (table, idColumn, id, data) => {
  const fields = Object.keys(data);
  const updates = fields.map((field, index) => `[${field}] = @p${index}`).join(", ");
  const request = pool.request();
  buildSqlParams(request, data);
  request.input("id", sql.Int, id);
  return request.query(`UPDATE ${table} SET ${updates} WHERE ${idColumn} = @id; SELECT @@ROWCOUNT AS affected;`);
};

const deleteCatalogItem = async (table, idColumn, id) => {
  return pool
    .request()
    .input("id", sql.Int, id)
    .query(`
      IF EXISTS(SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('${table}') AND name = 'Activo')
        UPDATE ${table} SET Activo = 0 WHERE ${idColumn} = @id;
      ELSE
        DELETE FROM ${table} WHERE ${idColumn} = @id;
      SELECT @@ROWCOUNT AS affected;
    `);
};

const simplifyValue = (value) => {
  if (value && typeof value === "object") {
    if ("id" in value) return value.id;
    if ("value" in value) return value.value;
  }
  return value;
};

const normalizeProviderPayload = (data) => {
  const normalized = { ...data };
  if ("Email" in normalized) { normalized.Correo = simplifyValue(normalized.Email); delete normalized.Email; }
  if ("Phone" in normalized) { normalized.Telefono = simplifyValue(normalized.Phone); delete normalized.Phone; }
  if ("Contact" in normalized) { normalized.Contacto = simplifyValue(normalized.Contact); delete normalized.Contact; }
  if ("Name" in normalized) { normalized.Nombre = simplifyValue(normalized.Name); delete normalized.Name; }
  return normalized;
};

const tableSchemas = {
  OrdenesCompra: {
    folio: "Folio", unidadnegocioid: "UnidadNegocioId",
    proveedorid: "ProveedorId", fecha: "Fecha", tipo: "Tipo",
    destino: "Destino",
    observaciones: "Observaciones", subtotal: "Subtotal", iva: "Iva", total: "Total",
    coniva: "ConIva",
    creador: "Creador", rechazado: "Rechazado", rechazadopor: "RechazadoPor",
    fecharechazo: "FechaRechazo", motivorechazo: "MotivoRechazo",
    modificadopor: "ModificadoPor", fechamodificacion: "FechaModificacion",
  },
  OrdenesCompraLineas: {
    cantidad: "Cantidad", descripcion: "Descripcion", unidadmedida: "UnidadMedida",
    preciounitario: "PrecioUnitario", total: "Total", subtotal: "Total", ordenlinea: "OrdenLinea",
    ordencompralid: "OrdenCompraId", ordencompraid: "OrdenCompraId",
    productoid: "ProductoId",
  },
  OrdenesCompraAprobaciones: {
    paso: "Paso", step: "Paso",
    etiqueta: "Etiqueta", label: "Etiqueta",
    aprobado: "Aprobado", aprobadopor: "AprobadoPor",
    fechaaprobacion: "FechaAprobacion", fecha: "FechaAprobacion",
    comentarios: "Comentarios",
    ordencompralid: "OrdenCompraId", ordencompraid: "OrdenCompraId",
  },
};

const normalizeRecord = (data, tableName) => {
  const schema = tableSchemas[tableName];
  if (!schema) return { ...data };
  const normalized = {};
  for (const [key, value] of Object.entries(data)) {
    const mappedKey = schema[key.toLowerCase()];
    if (mappedKey) normalized[mappedKey] = simplifyValue(value);
  }
  return normalized;
};

const insertCatalogItemInTransaction = async (transaction, table, data) => {
  const fields = Object.keys(data);
  const columns = fields.map((field) => `[${field}]`).join(", ");
  const values = fields.map((_, index) => `@p${index}`).join(", ");
  const request = new sql.Request(transaction);
  buildSqlParams(request, data);
  const result = await request.query(`INSERT INTO ${table} (${columns}) VALUES (${values}); SELECT SCOPE_IDENTITY() AS id;`);
  return result.recordset[0].id;
};

const insertOrderWithDetails = async (data) => {
  const rawOrderData = { ...data };
  const lineItems = rawOrderData.LineItems || rawOrderData.lineItems || [];
  const approvals = rawOrderData.Aprobaciones || rawOrderData.aprobaciones || [];
  delete rawOrderData.LineItems; delete rawOrderData.lineItems;
  delete rawOrderData.Aprobaciones; delete rawOrderData.aprobaciones;

  const orderData = normalizeRecord(rawOrderData, "OrdenesCompra");
  // Folio will be set after INSERT using the actual DB-assigned ID (no race condition)
  delete orderData.Folio;

  const transaction = new sql.Transaction(pool);
  try {
    await transaction.begin();
    const orderId = await insertCatalogItemInTransaction(transaction, "OrdenesCompra", orderData);
    // Generate folio from the real ID and update in the same transaction
    const folio = generateOrderFolio(orderId);
    await new sql.Request(transaction)
      .input("folio", sql.NVarChar(50), folio)
      .input("id", sql.Int, orderId)
      .query("UPDATE OrdenesCompra SET Folio = @folio WHERE OrdenCompraId = @id");
    for (const item of lineItems) {
      await insertCatalogItemInTransaction(transaction, "OrdenesCompraLineas", normalizeRecord({ ...item, OrdenCompraId: orderId }, "OrdenesCompraLineas"));
      // Stock se actualiza al confirmar recepción (POST /api/ordenescompra/:id/recepcion)
    }
    for (const approval of approvals) {
      await insertCatalogItemInTransaction(transaction, "OrdenesCompraAprobaciones", normalizeRecord({ ...approval, OrdenCompraId: orderId }, "OrdenesCompraAprobaciones"));
    }
    await transaction.commit();
    return orderId;
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};

const generateOrderFolio = (id) => {
  const year = new Date().getFullYear();
  return `OC-${year}-${String(id).padStart(6, "0")}`;
};

// ─── Middleware JWT ───────────────────────────────────────────────────────────
function autenticar(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "No autorizado" });
  }
  try {
    req.usuario = jwt.verify(auth.slice(7), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Token inválido o expirado" });
  }
}

function soloAdmin(req, res, next) {
  if (!req.usuario || req.usuario.rol !== "admin") {
    return res.status(403).json({ error: "Acceso solo para administradores" });
  }
  next();
}

function soloEncargadoVehiculos(req, res, next) {
  const rolesPermitidos = ['admin', 'encargado_vehiculos', 'mentor_lider'];
  if (!req.usuario || !rolesPermitidos.includes(req.usuario.rol)) {
    return res.status(403).json({ error: 'Solo el encargado de vehículos o mentor líder puede realizar esta acción' });
  }
  next();
}

function soloAdminOJefeSeg(req, res, next) {
  const rolesPermitidos = ['admin', 'jefe_seguridad'];
  if (!req.usuario || !rolesPermitidos.includes(req.usuario.rol)) {
    return res.status(403).json({ error: 'Acceso solo para administradores o jefe de seguridad' });
  }
  next();
}

// TEST
app.get("/", (req, res) => res.send("API funcionando"));

// ─── AUTH ─────────────────────────────────────────────────────────────────────
async function getVistasDeRol(rol) {
  try {
    const r = await pool.request()
      .input('rol', sql.NVarChar(50), rol)
      .query('SELECT Vista FROM dbo.PermisosRol WHERE Rol = @rol ORDER BY Vista');
    return r.recordset.map(x => x.Vista);
  } catch { return []; }
}

app.get("/api/auth/me", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await pool.request()
      .input("id", sql.Int, req.usuario.id)
      .query("SELECT UsuarioId, Correo, Nombre, Rol, DebeReiniciarPass, Activo FROM dbo.Usuarios WHERE UsuarioId=@id AND Activo=1");
    if (!result.recordset[0]) return res.status(404).json({ error: "Usuario no encontrado" });
    const u = result.recordset[0];
    const newToken = jwt.sign(
      { id: u.UsuarioId, correo: u.Correo, nombre: u.Nombre, rol: u.Rol },
      JWT_SECRET,
      { expiresIn: "30d" }
    );
    const vistas = await getVistasDeRol(u.Rol);
    res.json({ token: newToken, usuario: { id: u.UsuarioId, correo: u.Correo, nombre: u.Nombre, rol: u.Rol, debeReiniciarPass: u.DebeReiniciarPass }, vistas });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { correo, password } = req.body;
    if (!correo || !password) return res.status(400).json({ error: "Correo y contraseña requeridos" });

    const result = await pool.request()
      .input("Correo", sql.NVarChar(150), correo.toLowerCase().trim())
      .query("SELECT * FROM dbo.Usuarios WHERE Correo = @Correo AND Activo = 1");

    const user = result.recordset[0];
    if (!user) return res.status(401).json({ error: "Credenciales inválidas" });

    const valid = await bcrypt.compare(password, user.PasswordHash);
    if (!valid) return res.status(401).json({ error: "Credenciales inválidas" });

    await pool.request()
      .input("id", sql.Int, user.UsuarioId)
      .query("UPDATE dbo.Usuarios SET UltimoAcceso = SYSUTCDATETIME() WHERE UsuarioId = @id");

    const token = jwt.sign(
      { id: user.UsuarioId, correo: user.Correo, nombre: user.Nombre, rol: user.Rol },
      JWT_SECRET,
      { expiresIn: "30d" }
    );

    const vistas = await getVistasDeRol(user.Rol);
    res.json({
      token,
      usuario: {
        id: user.UsuarioId,
        correo: user.Correo,
        nombre: user.Nombre,
        rol: user.Rol,
        debeReiniciarPass: Boolean(user.DebeReiniciarPass),
      },
      vistas,
    });
  } catch (err) {
    console.log("❌ LOGIN:", err);
    res.status(500).json({ error: "Error al iniciar sesión" });
  }
});

app.post("/api/auth/cambiar-password", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith("Bearer ")) return res.status(401).json({ error: "No autorizado" });
    let decoded;
    try { decoded = jwt.verify(auth.slice(7), JWT_SECRET); }
    catch { return res.status(401).json({ error: "Token inválido o expirado" }); }

    const { passwordActual, passwordNuevo } = req.body;
    if (!passwordActual || !passwordNuevo) return res.status(400).json({ error: "Faltan contraseñas" });
    if (passwordNuevo.length < 6) return res.status(400).json({ error: "Mínimo 6 caracteres" });

    const result = await pool.request()
      .input("id", sql.Int, decoded.id)
      .query("SELECT PasswordHash FROM dbo.Usuarios WHERE UsuarioId = @id AND Activo = 1");

    const user = result.recordset[0];
    if (!user) return res.status(404).json({ error: "Usuario no encontrado" });

    const valid = await bcrypt.compare(passwordActual, user.PasswordHash);
    if (!valid) return res.status(400).json({ error: "La contraseña actual no es correcta" });

    const newHash = await bcrypt.hash(passwordNuevo, 10);
    await pool.request()
      .input("id", sql.Int, decoded.id)
      .input("hash", sql.NVarChar(255), newHash)
      .query("UPDATE dbo.Usuarios SET PasswordHash = @hash, DebeReiniciarPass = 0 WHERE UsuarioId = @id");

    res.json({ ok: true });
  } catch (err) {
    console.log("❌ CAMBIAR PASSWORD:", err);
    res.status(500).json({ error: "Error al cambiar contraseña" });
  }
});

app.post("/api/auth/recuperar", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { correo } = req.body;
    if (!correo) return res.status(400).json({ error: "Correo requerido" });

    const result = await pool.request()
      .input("Correo", sql.NVarChar(150), correo.toLowerCase().trim())
      .query("SELECT UsuarioId FROM dbo.Usuarios WHERE Correo = @Correo AND Activo = 1");

    if (!result.recordset[0]) return res.json({ ok: true });

    const uid = result.recordset[0].UsuarioId;
    const code = Math.random().toString(36).slice(2, 8).toUpperCase();
    const expiracion = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await pool.request()
      .input("uid", sql.Int, uid)
      .query("UPDATE dbo.TokensRecuperacion SET Usado = 1 WHERE UsuarioId = @uid AND Usado = 0");

    await pool.request()
      .input("uid", sql.Int, uid)
      .input("token", sql.NVarChar(20), code)
      .input("exp", sql.DateTime2, expiracion)
      .query("INSERT INTO dbo.TokensRecuperacion (UsuarioId, Token, Expiracion) VALUES (@uid, @token, @exp)");

    console.log(`Código recuperación para ${correo}: ${code}`);
    res.json({ ok: true, codigo: code });
  } catch (err) {
    console.log("❌ RECUPERAR:", err);
    res.status(500).json({ error: "Error al procesar solicitud" });
  }
});

app.post("/api/auth/restablecer", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { correo, codigo, passwordNuevo } = req.body;
    if (!correo || !codigo || !passwordNuevo) return res.status(400).json({ error: "Faltan campos" });
    if (passwordNuevo.length < 6) return res.status(400).json({ error: "Mínimo 6 caracteres" });

    const result = await pool.request()
      .input("correo", sql.NVarChar(150), correo.toLowerCase().trim())
      .input("token", sql.NVarChar(20), codigo.toUpperCase().trim())
      .query(`
        SELECT u.UsuarioId, t.TokenId
        FROM dbo.Usuarios u
        JOIN dbo.TokensRecuperacion t ON t.UsuarioId = u.UsuarioId
        WHERE u.Correo = @correo AND t.Token = @token
          AND t.Usado = 0 AND t.Expiracion > SYSUTCDATETIME() AND u.Activo = 1
      `);

    if (!result.recordset[0]) return res.status(400).json({ error: "Código inválido o expirado" });

    const { UsuarioId, TokenId } = result.recordset[0];
    const newHash = await bcrypt.hash(passwordNuevo, 10);

    await pool.request()
      .input("id", sql.Int, UsuarioId)
      .input("hash", sql.NVarChar(255), newHash)
      .query("UPDATE dbo.Usuarios SET PasswordHash = @hash, DebeReiniciarPass = 0 WHERE UsuarioId = @id");

    await pool.request()
      .input("tid", sql.Int, TokenId)
      .query("UPDATE dbo.TokensRecuperacion SET Usado = 1 WHERE TokenId = @tid");

    res.json({ ok: true });
  } catch (err) {
    console.log("❌ RESTABLECER:", err);
    res.status(500).json({ error: "Error al restablecer contraseña" });
  }
});

// ─── USUARIOS (solo admin) ────────────────────────────────────────────────────
app.get("/api/usuarios", autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await pool.request().query(
      "SELECT UsuarioId, Correo, Nombre, Rol, DebeReiniciarPass, Activo, FechaCreacion, UltimoAcceso FROM dbo.Usuarios ORDER BY Nombre"
    );
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ error: "Error al listar usuarios" });
  }
});

app.post("/api/usuarios", autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { correo, nombre, rol, passwordInicial } = req.body;
    if (!correo || !nombre) return res.status(400).json({ error: "Correo y nombre requeridos" });

    const hash = await bcrypt.hash(passwordInicial || "Udat2024!", 10);
    const result = await pool.request()
      .input("Correo", sql.NVarChar(150), correo.toLowerCase().trim())
      .input("Hash", sql.NVarChar(255), hash)
      .input("Nombre", sql.NVarChar(200), nombre.trim())
      .input("Rol", sql.NVarChar(50), rol || "empleado")
      .query(`INSERT INTO dbo.Usuarios (Correo, PasswordHash, Nombre, Rol, DebeReiniciarPass)
              OUTPUT INSERTED.UsuarioId VALUES (@Correo, @Hash, @Nombre, @Rol, 1)`);

    res.status(201).json({ id: result.recordset[0].UsuarioId });
  } catch (err) {
    if (err.number === 2627 || err.number === 2601)
      return res.status(400).json({ error: "Ya existe un usuario con ese correo" });
    res.status(500).json({ error: "Error al crear usuario" });
  }
});

app.put("/api/usuarios/:id", autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { nombre, rol, activo, correo } = req.body;
    const uid = Number(req.params.id);
    const prev = await pool.request().input("id", sql.Int, uid)
      .query("SELECT Nombre, Correo FROM dbo.Usuarios WHERE UsuarioId = @id");
    const anteriorNombre = prev.recordset[0]?.Nombre;

    let updateQ = "UPDATE dbo.Usuarios SET Nombre = @Nombre, Rol = @Rol, Activo = @Activo";
    const rq = pool.request()
      .input("id", sql.Int, uid)
      .input("Nombre", sql.NVarChar(200), nombre)
      .input("Rol", sql.NVarChar(50), rol)
      .input("Activo", sql.Bit, activo !== false ? 1 : 0);
    if (correo) {
      updateQ += ", Correo = @Correo";
      rq.input("Correo", sql.NVarChar(150), correo);
    }
    updateQ += " WHERE UsuarioId = @id";
    await rq.query(updateQ);

    if (anteriorNombre && nombre && anteriorNombre !== nombre) {
      await pool.request()
        .input("old", sql.NVarChar(200), anteriorNombre)
        .input("new", sql.NVarChar(200), nombre)
        .query("UPDATE dbo.OrdenesCompra SET Creador = @new WHERE Creador = @old");
    }
    res.sendStatus(204);
  } catch (err) {
    res.status(500).json({ error: err.message || "Error al actualizar usuario" });
  }
});

app.post("/api/usuarios/:id/resetear", autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const temp = req.body.password || "Udat2024!";
    const hash = await bcrypt.hash(temp, 10);
    await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .input("hash", sql.NVarChar(255), hash)
      .query("UPDATE dbo.Usuarios SET PasswordHash = @hash, DebeReiniciarPass = 1 WHERE UsuarioId = @id");
    res.json({ ok: true, passwordTemporal: temp });
  } catch (err) {
    res.status(500).json({ error: "Error al resetear contraseña" });
  }
});

// ─── CATÁLOGOS ────────────────────────────────────────────────────────────────
app.get("/api/catalogos/cursos", async (req, res) => {
  try {
    if (!pool) return res.status(500).send("No hay conexión SQL");
    const todos = req.query.todos === '1';
    const result = await pool.request().query(
      todos ? `SELECT * FROM Cursos ORDER BY Nombre` : `SELECT * FROM Cursos WHERE Activo = 1 ORDER BY Nombre`
    );
    res.json(result.recordset.map((r) => ({ ...r, TipoCosto: r.TipoCosto == null ? "" : r.TipoCosto })));
  } catch (err) { console.log("❌ ERROR CURSOS:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/cursos", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("Cursos", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR CURSO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/cursos/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("Cursos", "CursoId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Curso no encontrado");
    // Sincronizar TipoCurso en AcademiaCursos si cambió
    if (req.body.TipoCurso !== undefined && req.body.Nombre) {
      await pool.request()
        .input('tipo', sql.NVarChar, req.body.TipoCurso || null)
        .input('nombre', sql.NVarChar, req.body.Nombre)
        .query(`UPDATE dbo.AcademiaCursos SET TipoCurso=@tipo WHERE Nombre=@nombre`);
    }
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR CURSO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/cursos/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("Cursos", "CursoId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Curso no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR CURSO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/clientes", async (req, res) => {
  try {
    const result = await pool.request().query(`SELECT EmpresaId AS ClienteId, Nombre FROM Empresas WHERE Activo = 1 ORDER BY Nombre`);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR EMPRESAS:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/clientes", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("Empresas", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR CLIENTE:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/clientes/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("Empresas", "EmpresaId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Cliente no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR CLIENTE:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/clientes/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("Empresas", "EmpresaId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Cliente no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR CLIENTE:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/coaches", async (req, res) => {
  try {
    const todos = req.query.todos === '1';
    const result = await pool.request().query(
      todos ? `SELECT * FROM Coaches ORDER BY Nombre` : `SELECT * FROM Coaches WHERE Activo = 1 ORDER BY Nombre`
    );
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR COACHES:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/coaches", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("Coaches", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR COACH:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/coaches/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("Coaches", "CoachId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Coach no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR COACH:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/coaches/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("Coaches", "CoachId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Coach no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR COACH:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/modalidades", async (req, res) => {
  try {
    const result = await pool.request().query(`SELECT * FROM Modalidades ORDER BY Nombre`);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR MODALIDADES:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/modalidades", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("Modalidades", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR MODALIDAD:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/modalidades/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("Modalidades", "ModalidadId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Modalidad no encontrada");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR MODALIDAD:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/modalidades/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("Modalidades", "ModalidadId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Modalidad no encontrada");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR MODALIDAD:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/conceptos", async (req, res) => {
  try {
    const result = await pool.request().query(`SELECT * FROM ConceptosCosto WHERE Activo = 1 ORDER BY Nombre`);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR CONCEPTOS:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/conceptos", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("ConceptosCosto", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR CONCEPTO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/conceptos/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("ConceptosCosto", "ConceptoCostoId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Concepto no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR CONCEPTO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/conceptos/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("ConceptosCosto", "ConceptoCostoId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Concepto no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR CONCEPTO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/proveedores", async (req, res) => {
  try {
    const result = await pool.request().query(`SELECT * FROM Proveedores WHERE Activo = 1 ORDER BY Nombre`);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR PROVEEDORES:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/proveedores", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("Proveedores", normalizeProviderPayload(req.body));
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR PROVEEDOR:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/proveedores/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("Proveedores", "ProveedorId", req.params.id, normalizeProviderPayload(req.body));
    if (result.recordset[0].affected === 0) return res.status(404).send("Proveedor no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR PROVEEDOR:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/proveedores/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("Proveedores", "ProveedorId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Proveedor no encontrado");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR PROVEEDOR:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/unidadesnegocio", async (req, res) => {
  try {
    const result = await pool.request().query(`SELECT * FROM UnidadesNegocio WHERE Activo = 1 ORDER BY Nombre`);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR UNIDADES DE NEGOCIO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/catalogos/unidadesnegocio", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await insertCatalogItem("UnidadesNegocio", req.body);
    res.status(201).json({ id: result.recordset[0].id });
  } catch (err) { console.log("❌ ERROR CREAR UNIDAD DE NEGOCIO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/catalogos/unidadesnegocio/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("UnidadesNegocio", "UnidadNegocioId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Unidad de negocio no encontrada");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR UNIDAD DE NEGOCIO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.delete("/api/catalogos/unidadesnegocio/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await deleteCatalogItem("UnidadesNegocio", "UnidadNegocioId", req.params.id);
    if (result.recordset[0].affected === 0) return res.status(404).send("Unidad de negocio no encontrada");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR UNIDAD DE NEGOCIO:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/participantes", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const search = (req.query.search || '').trim();
    if (!search || search.length < 2) {
      return res.json([]);
    }
    const result = await pool.request()
      .input("search", sql.NVarChar(200), `%${search}%`)
      .input("searchNum", sql.NVarChar(200), `${search}%`)
      .query(`
        SELECT TOP 50
          NumeroEmpleado AS EmpleadoId,
          NumeroEmpleado,
          LTRIM(RTRIM(
            ISNULL(Nombre,'') + ' ' +
            ISNULL(ApellidoPaterno,'') + ' ' +
            ISNULL(ApellidoMaterno,'')
          )) AS NombreCompleto,
          ISNULL(Empresa,'') AS Empresa,
          ISNULL(UnidadNegocio,'') AS UnidadNegocio,
          ISNULL(Terminal,'') AS Terminal,
          ISNULL(CorreoElectronico,'') AS Correo,
          ISNULL(Plaza,'') AS Plaza,
          ISNULL(Area,'') AS Area
        FROM [biUDAT].[STG].[tPlantillaColaboradoresTrayecto]
        WHERE BActivo = 1
          AND (
            LTRIM(RTRIM(
              ISNULL(Nombre,'') + ' ' +
              ISNULL(ApellidoPaterno,'') + ' ' +
              ISNULL(ApellidoMaterno,'')
            )) LIKE @search
            OR CAST(NumeroEmpleado AS NVARCHAR(50)) LIKE @searchNum
          )
        ORDER BY Nombre, ApellidoPaterno
      `);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR PARTICIPANTES:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/catalogos/estados", async (req, res) => {
  res.json([
    { Id: 1, Nombre: "Borrador" },
    { Id: 2, Nombre: "Enviado" },
    { Id: 3, Nombre: "Aprobado" },
    { Id: 4, Nombre: "Rechazado" },
  ]);
});

// ─── COTIZACIONES ─────────────────────────────────────────────────────────────
app.get("/api/cotizaciones/generate/folio", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query("SELECT COUNT(*) AS Total FROM Cotizaciones");
    const n = (r.recordset[0]?.Total || 0) + 1;
    res.json({ folio: `COT-${String(n).padStart(6, "0")}` });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/api/cotizaciones", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const soloMias = req.usuario.rol === 'empleado';
    const request = pool.request();
    if (soloMias) request.input("nombre", sql.NVarChar(150), req.usuario.nombre);
    const result = await request.query(`
      SELECT c.*,
        cl.Nombre AS Cliente,
        cu.Nombre AS Curso,
        co.Nombre AS Coach,
        m.Nombre AS Modalidad
      FROM Cotizaciones c
      LEFT JOIN Empresas cl    ON c.ClienteId   = cl.EmpresaId
      LEFT JOIN Cursos cu      ON c.CursoId     = cu.CursoId
      LEFT JOIN Coaches co     ON c.CoachId     = co.CoachId
      LEFT JOIN Modalidades m  ON c.ModalidadId = m.ModalidadId
      ${soloMias ? "WHERE c.CreadoPor = @nombre" : ""}
      ORDER BY c.FechaCreacion DESC, c.CotizacionId DESC
    `);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR COTIZACIONES:", err); res.status(500).json({ error: err.message }); }
});

app.get("/api/cotizaciones/pendientes/list", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await pool.request().query(`
      SELECT c.*,
        cl.Nombre AS Cliente,
        cu.Nombre AS Curso,
        co.Nombre AS Coach
      FROM Cotizaciones c
      LEFT JOIN Empresas cl ON c.ClienteId = cl.EmpresaId
      LEFT JOIN Cursos cu   ON c.CursoId   = cu.CursoId
      LEFT JOIN Coaches co  ON c.CoachId   = co.CoachId
      WHERE c.Estado = 'Pendiente'
      ORDER BY c.FechaCreacion DESC
    `);
    res.json(result.recordset);
  } catch (err) { console.log("❌ ERROR COTIZACIONES PENDIENTES:", err); res.status(500).json({ error: err.message }); }
});

app.get("/api/cotizaciones/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const cotRes = await pool.request().input("id", sql.Int, id).query(`
      SELECT c.*,
        cl.Nombre AS Cliente, cu.Nombre AS Curso,
        co.Nombre AS Coach,  m.Nombre  AS Modalidad,
        cu.Horas  AS HorasCurso
      FROM Cotizaciones c
      LEFT JOIN Empresas cl   ON c.ClienteId   = cl.EmpresaId
      LEFT JOIN Cursos cu     ON c.CursoId     = cu.CursoId
      LEFT JOIN Coaches co    ON c.CoachId     = co.CoachId
      LEFT JOIN Modalidades m ON c.ModalidadId = m.ModalidadId
      WHERE c.CotizacionId = @id`);
    if (!cotRes.recordset.length) return res.status(404).send("Cotización no encontrada");

    const partRes = await pool.request().input("id", sql.Int, id)
      .query("SELECT * FROM CotizacionParticipantes WHERE CotizacionId = @id");

    let costos = [];
    try {
      const costosRes = await pool.request().input("id", sql.Int, id)
        .query("SELECT * FROM CotizacionCostos WHERE CotizacionId = @id ORDER BY Orden");
      costos = costosRes.recordset;
    } catch (_) { /* tabla de costos opcional */ }

    res.json({ cotizacion: cotRes.recordset[0], costos, participantes: partRes.recordset });
  } catch (err) { console.log("❌ ERROR COTIZACION POR ID:", err); res.status(500).json({ error: err.message }); }
});

app.post("/api/cotizaciones", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const costos       = d.costos       || [];
    const participantes= d.participantes|| [];

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      // Detectar columnas opcionales: EstadoId/Estado, FKs, columnas de margen desglosado
      const schemaCheck = await new sql.Request(transaction).query(`
        SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME='Cotizaciones' AND COLUMN_NAME IN (
          'EstadoId','Estado','ClienteId','CursoId','CoachId','ModalidadId',
          'MargenUtilidadPctDirectos','MargenUtilidadDirectos',
          'MargenUtilidadPctIndirectos','MargenUtilidadIndirectos'
        )
      `);
      const existingCols = new Set(schemaCheck.recordset.map(r => r.COLUMN_NAME));

      const req1 = new sql.Request(transaction);
      const cols = [
        "Folio","DuracionDias","SesionesPorDia","ParticipantesCantidad",
        "FechaInicio","FechaFin","Observaciones",
        "TotalCostosDirectos","TotalCostosIndirectos","TotalCostos",
        "MargenUtilidadPct","MargenUtilidad","TotalConGanancia",
        "PrecioPorParticipante","PrecioSugeridoPorParticipante","CreadoPor",
        "FechaCreacion",
      ];
      req1
        .input("Folio",                          sql.NVarChar(50),      d.folio || "COT-000000")
        .input("DuracionDias",                   sql.Int,               d.duracionDias          || null)
        .input("SesionesPorDia",                 sql.Int,               d.sesionesPorDia        || null)
        .input("ParticipantesCantidad",          sql.Int,               d.participantesCantidad || null)
        .input("FechaInicio",                    sql.Date,              d.fechaInicio           || null)
        .input("FechaFin",                       sql.Date,              d.fechaFin              || null)
        .input("Observaciones",                  sql.NVarChar(sql.MAX), d.observaciones         || null)
        .input("TotalCostosDirectos",            sql.Decimal(18,2),     d.totalCostosDirectos   || 0)
        .input("TotalCostosIndirectos",          sql.Decimal(18,2),     d.totalCostosIndirectos || 0)
        .input("TotalCostos",                    sql.Decimal(18,2),     d.totalCostos           || 0)
        .input("MargenUtilidadPct",              sql.Decimal(18,4),     d.margenUtilidadPct     || 0)
        .input("MargenUtilidad",                 sql.Decimal(18,2),     d.margenUtilidad        || 0)
        .input("TotalConGanancia",               sql.Decimal(18,2),     d.totalConGanancia      || 0)
        .input("PrecioPorParticipante",          sql.Decimal(18,2),     d.precioPorParticipante || 0)
        .input("PrecioSugeridoPorParticipante",  sql.Decimal(18,2),     d.precioSugeridoPorParticipante || 0)
        .input("CreadoPor",                      sql.NVarChar(150),     d.creadoPor || null)
        .input("FechaCreacion",                  sql.DateTime2,         new Date());

      // Columnas de margen desglosado: solo si existen en la tabla
      if (existingCols.has("MargenUtilidadPctDirectos")) {
        cols.push("MargenUtilidadPctDirectos");
        req1.input("MargenUtilidadPctDirectos", sql.Decimal(18,4), d.margenUtilidadPctDirectos ?? null);
      }
      if (existingCols.has("MargenUtilidadDirectos")) {
        cols.push("MargenUtilidadDirectos");
        req1.input("MargenUtilidadDirectos", sql.Decimal(18,2), d.margenUtilidadDirectos ?? null);
      }
      if (existingCols.has("MargenUtilidadPctIndirectos")) {
        cols.push("MargenUtilidadPctIndirectos");
        req1.input("MargenUtilidadPctIndirectos", sql.Decimal(18,4), d.margenUtilidadPctIndirectos ?? null);
      }
      if (existingCols.has("MargenUtilidadIndirectos")) {
        cols.push("MargenUtilidadIndirectos");
        req1.input("MargenUtilidadIndirectos", sql.Decimal(18,2), d.margenUtilidadIndirectos ?? null);
      }

      // Estado: siempre "Pendiente" al crear — el flujo de aprobación lo cambia
      if (existingCols.has("EstadoId")) {
        cols.push("EstadoId");
        req1.input("EstadoId", sql.Int, 1);
      } else if (existingCols.has("Estado")) {
        cols.push("Estado");
        req1.input("Estado", sql.NVarChar(50), "Pendiente");
      }

      // FK opcionales: solo incluir si el campo fue enviado (evita NOT NULL violation)
      if (d.clienteId  && existingCols.has("ClienteId"))  { cols.push("ClienteId");   req1.input("ClienteId",   sql.Int, Number(d.clienteId));   }
      if (d.cursoId    && existingCols.has("CursoId"))    { cols.push("CursoId");     req1.input("CursoId",     sql.Int, Number(d.cursoId));     }
      if (d.coachId    && existingCols.has("CoachId"))    { cols.push("CoachId");     req1.input("CoachId",     sql.Int, Number(d.coachId));     }
      if (d.modalidadId&& existingCols.has("ModalidadId")){ cols.push("ModalidadId"); req1.input("ModalidadId", sql.Int, Number(d.modalidadId)); }

      const vals = cols.map(c => `@${c}`);
      const result = await req1.query(
        `INSERT INTO Cotizaciones (${cols.join(",")}) VALUES (${vals.join(",")});
         SELECT SCOPE_IDENTITY() AS id;`
      );

      const cotizacionId = result.recordset[0].id;

      for (const p of participantes) {
        await new sql.Request(transaction)
          .input("CotizacionId",   sql.Int,               cotizacionId)
          .input("EmpleadoId",     sql.Int,               p.empleadoId     || null)
          .input("NombreCompleto", sql.NVarChar(300),     p.nombreCompleto || null)
          .input("Empresa",        sql.NVarChar(200),     p.empresa        || null)
          .input("Factura2",       sql.NVarChar(200),     p.factura2       || null)
          .input("Factura3",       sql.NVarChar(200),     p.factura3       || null)
          .input("Observaciones",  sql.NVarChar(sql.MAX), p.observaciones  || null)
          .query(`INSERT INTO CotizacionParticipantes
            (CotizacionId,EmpleadoId,NombreCompleto,Empresa,Factura2,Factura3,Observaciones)
            VALUES(@CotizacionId,@EmpleadoId,@NombreCompleto,@Empresa,@Factura2,@Factura3,@Observaciones)`);
      }

      await transaction.commit();

      // Costos: intento separado, no afecta el guardado principal si falla
      for (let i = 0; i < costos.length; i++) {
        const c = costos[i];
        try {
          await pool.request()
            .input("CotizacionId",  sql.Int,           cotizacionId)
            .input("Concepto",      sql.NVarChar(200),  c.concepto    || null)
            .input("TipoCalculo",   sql.NVarChar(100),  c.tipoCalculo || null)
            .input("Formula",       sql.NVarChar(200),  c.formula     || null)
            .input("TipoCosto",     sql.NVarChar(100),  c.tipoCosto   || null)
            .input("CostoUnitario", sql.Decimal(18,2),  Number(c.costoUnitario) || 0)
            .input("Cantidad",      sql.NVarChar(50),   String(c.cantidad ?? ""))
            .input("Total",         sql.Decimal(18,2),  Number(c.total) || 0)
            .input("Orden",         sql.Int,            c.orden || i + 1)
            .query(`INSERT INTO CotizacionCostos
              (CotizacionId,Concepto,TipoCalculo,Formula,TipoCosto,CostoUnitario,Cantidad,Total,Orden)
              VALUES(@CotizacionId,@Concepto,@TipoCalculo,@Formula,@TipoCosto,@CostoUnitario,@Cantidad,@Total,@Orden)`);
        } catch (costErr) {
          console.log("⚠️ No se guardaron costos (tabla CotizacionCostos):", costErr.message);
        }
      }

      res.status(201).json({ cotizacionId, id: cotizacionId });

      // Notificar al autorizador1 y al creador (sin bloquear la respuesta)
      ;(async () => {
        try {
          const [emailsAut, emailsCreador] = await Promise.all([
            getEmailsDeRol("autorizador1"),
            getEmailDeUsuario(d.creadoPor),
          ]);
          let clienteNombre = null, cursoNombre = null;
          try {
            if (d.clienteId) {
              const r = await pool.request().input('_cid', sql.Int, Number(d.clienteId))
                .query('SELECT Nombre FROM Empresas WHERE EmpresaId=@_cid');
              clienteNombre = r.recordset[0]?.Nombre || null;
            }
            if (d.cursoId) {
              const r = await pool.request().input('_cuid', sql.Int, Number(d.cursoId))
                .query('SELECT Nombre FROM Cursos WHERE CursoId=@_cuid');
              cursoNombre = r.recordset[0]?.Nombre || null;
            }
          } catch (e) { console.log('⚠️ Error obteniendo nombres para email cotización:', e.message); }

          console.log(`📧 Cotización ${d.folio} — autorizadores encontrados: ${emailsAut.join(',') || 'ninguno'}`);
          if (emailsAut.length) {
            await sendMail(emailsAut, `Nueva cotización ${d.folio} requiere su aprobación`,
              emailCotizacionPendiente(d.folio, clienteNombre, cursoNombre, d.totalConGanancia, d.creadoPor));
            console.log(`✅ Email cotización enviado a autorizador1: ${emailsAut.join(',')}`);
          }
          if (emailsCreador.length) {
            await sendMail(emailsCreador, `Tu cotización ${d.folio} fue registrada y está pendiente de aprobación`,
              emailCotizacionConfirmacion(d.folio, d.totalConGanancia, d.creadoPor));
          }
        } catch (e) { console.log('❌ Error enviando email cotización:', e.message); }
      })();
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  } catch (err) { console.log("❌ ERROR CREAR COTIZACIÓN:", err); res.status(500).json({ error: err.message }); }
});

app.delete("/api/cotizaciones/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const t = new sql.Transaction(pool);
    await t.begin();
    try {
      await new sql.Request(t).input("id", sql.Int, id).query("DELETE FROM CotizacionParticipantes WHERE CotizacionId=@id");
      try { await new sql.Request(t).input("id", sql.Int, id).query("DELETE FROM CotizacionCostos WHERE CotizacionId=@id"); } catch (_) {}
      const r = await new sql.Request(t).input("id", sql.Int, id).query("DELETE FROM Cotizaciones WHERE CotizacionId=@id");
      await t.commit();
      if (r.rowsAffected[0] === 0) return res.status(404).json({ error: "Cotización no encontrada" });
      res.sendStatus(204);
    } catch (err) { await t.rollback(); throw err; }
  } catch (err) { console.log("❌ ERROR ELIMINAR COTIZACIÓN:", err); res.status(500).json({ error: err.message }); }
});

app.put("/api/cotizaciones/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body, id = Number(req.params.id);
    const costos = d.costos || [];
    const participantes = d.participantes || [];

    // Solo el creador (o admin) puede editar
    const cotCheck = await pool.request().input("id", sql.Int, id)
      .query("SELECT CreadoPor FROM Cotizaciones WHERE CotizacionId=@id");
    if (!cotCheck.recordset.length) return res.status(404).json({ error: "Cotización no encontrada" });
    const creador = cotCheck.recordset[0].CreadoPor;
    if (req.usuario.rol !== 'admin' && req.usuario.nombre !== creador) {
      return res.status(403).json({ error: "Solo el creador puede editar esta cotización" });
    }

    const schemaCheck = await pool.request().query(`
      SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME='Cotizaciones' AND COLUMN_NAME IN (
        'ClienteId','CursoId','CoachId','ModalidadId',
        'MargenUtilidadPctDirectos','MargenUtilidadDirectos',
        'MargenUtilidadPctIndirectos','MargenUtilidadIndirectos'
      )
    `);
    const existingCols = new Set(schemaCheck.recordset.map(r => r.COLUMN_NAME));

    const setParts = [
      "DuracionDias=@DuracionDias","SesionesPorDia=@SesionesPorDia",
      "ParticipantesCantidad=@ParticipantesCantidad",
      "FechaInicio=@FechaInicio","FechaFin=@FechaFin","Observaciones=@Observaciones",
      "TotalCostosDirectos=@TotalCostosDirectos","TotalCostosIndirectos=@TotalCostosIndirectos",
      "TotalCostos=@TotalCostos","MargenUtilidadPct=@MargenUtilidadPct",
      "MargenUtilidad=@MargenUtilidad","TotalConGanancia=@TotalConGanancia",
      "PrecioPorParticipante=@PrecioPorParticipante",
      "PrecioSugeridoPorParticipante=@PrecioSugeridoPorParticipante",
      "Estado='Pendiente'",
    ];

    const req1 = pool.request()
      .input("id",                            sql.Int,               id)
      .input("DuracionDias",                  sql.Int,               d.duracionDias          || null)
      .input("SesionesPorDia",                sql.Int,               d.sesionesPorDia        || null)
      .input("ParticipantesCantidad",         sql.Int,               d.participantesCantidad || null)
      .input("FechaInicio",                   sql.Date,              d.fechaInicio           || null)
      .input("FechaFin",                      sql.Date,              d.fechaFin              || null)
      .input("Observaciones",                 sql.NVarChar(sql.MAX), d.observaciones         || null)
      .input("TotalCostosDirectos",           sql.Decimal(18,2),     d.totalCostosDirectos   || 0)
      .input("TotalCostosIndirectos",         sql.Decimal(18,2),     d.totalCostosIndirectos || 0)
      .input("TotalCostos",                   sql.Decimal(18,2),     d.totalCostos           || 0)
      .input("MargenUtilidadPct",             sql.Decimal(18,4),     d.margenUtilidadPct     || 0)
      .input("MargenUtilidad",                sql.Decimal(18,2),     d.margenUtilidad        || 0)
      .input("TotalConGanancia",              sql.Decimal(18,2),     d.totalConGanancia      || 0)
      .input("PrecioPorParticipante",         sql.Decimal(18,2),     d.precioPorParticipante || 0)
      .input("PrecioSugeridoPorParticipante", sql.Decimal(18,2),     d.precioSugeridoPorParticipante || 0);

    if (d.clienteId   && existingCols.has("ClienteId"))   { setParts.push("ClienteId=@ClienteId");     req1.input("ClienteId",   sql.Int, Number(d.clienteId));   }
    if (d.cursoId     && existingCols.has("CursoId"))     { setParts.push("CursoId=@CursoId");         req1.input("CursoId",     sql.Int, Number(d.cursoId));     }
    if (d.coachId     && existingCols.has("CoachId"))     { setParts.push("CoachId=@CoachId");         req1.input("CoachId",     sql.Int, Number(d.coachId));     }
    if (d.modalidadId && existingCols.has("ModalidadId")) { setParts.push("ModalidadId=@ModalidadId"); req1.input("ModalidadId", sql.Int, Number(d.modalidadId)); }
    if (existingCols.has("MargenUtilidadPctDirectos"))   { setParts.push("MargenUtilidadPctDirectos=@MargenUtilidadPctDirectos");    req1.input("MargenUtilidadPctDirectos",   sql.Decimal(18,4), d.margenUtilidadPctDirectos   ?? null); }
    if (existingCols.has("MargenUtilidadDirectos"))      { setParts.push("MargenUtilidadDirectos=@MargenUtilidadDirectos");          req1.input("MargenUtilidadDirectos",      sql.Decimal(18,2), d.margenUtilidadDirectos      ?? null); }
    if (existingCols.has("MargenUtilidadPctIndirectos")) { setParts.push("MargenUtilidadPctIndirectos=@MargenUtilidadPctIndirectos"); req1.input("MargenUtilidadPctIndirectos", sql.Decimal(18,4), d.margenUtilidadPctIndirectos  ?? null); }
    if (existingCols.has("MargenUtilidadIndirectos"))    { setParts.push("MargenUtilidadIndirectos=@MargenUtilidadIndirectos");      req1.input("MargenUtilidadIndirectos",    sql.Decimal(18,2), d.margenUtilidadIndirectos    ?? null); }

    await req1.query(`UPDATE Cotizaciones SET ${setParts.join(",")} WHERE CotizacionId=@id`);

    await pool.request().input("id", sql.Int, id)
      .query("DELETE FROM CotizacionParticipantes WHERE CotizacionId=@id");
    for (const p of participantes) {
      await pool.request()
        .input("CotizacionId",   sql.Int,               id)
        .input("EmpleadoId",     sql.Int,               p.empleadoId     || null)
        .input("NombreCompleto", sql.NVarChar(300),     p.nombreCompleto || null)
        .input("Empresa",        sql.NVarChar(200),     p.empresa        || null)
        .input("Factura2",       sql.NVarChar(200),     p.factura2       || null)
        .input("Factura3",       sql.NVarChar(200),     p.factura3       || null)
        .input("Observaciones",  sql.NVarChar(sql.MAX), p.observaciones  || null)
        .query(`INSERT INTO CotizacionParticipantes
          (CotizacionId,EmpleadoId,NombreCompleto,Empresa,Factura2,Factura3,Observaciones)
          VALUES(@CotizacionId,@EmpleadoId,@NombreCompleto,@Empresa,@Factura2,@Factura3,@Observaciones)`);
    }

    try {
      await pool.request().input("id", sql.Int, id)
        .query("DELETE FROM CotizacionCostos WHERE CotizacionId=@id");
      for (let i = 0; i < costos.length; i++) {
        const c = costos[i];
        await pool.request()
          .input("CotizacionId",  sql.Int,           id)
          .input("Concepto",      sql.NVarChar(200),  c.concepto    || null)
          .input("TipoCalculo",   sql.NVarChar(100),  c.tipoCalculo || null)
          .input("Formula",       sql.NVarChar(200),  c.formula     || null)
          .input("TipoCosto",     sql.NVarChar(100),  c.tipoCosto   || null)
          .input("CostoUnitario", sql.Decimal(18,2),  Number(c.costoUnitario) || 0)
          .input("Cantidad",      sql.NVarChar(50),   String(c.cantidad ?? ""))
          .input("Total",         sql.Decimal(18,2),  Number(c.total) || 0)
          .input("Orden",         sql.Int,            c.orden || i + 1)
          .query(`INSERT INTO CotizacionCostos
            (CotizacionId,Concepto,TipoCalculo,Formula,TipoCosto,CostoUnitario,Cantidad,Total,Orden)
            VALUES(@CotizacionId,@Concepto,@TipoCalculo,@Formula,@TipoCosto,@CostoUnitario,@Cantidad,@Total,@Orden)`);
      }
    } catch (costErr) {
      console.log("⚠️ Error actualizando costos:", costErr.message);
    }

    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR COTIZACIÓN:", err); res.status(500).json({ error: err.message }); }
});

app.post("/api/cotizaciones/:id/enviar", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    await pool.request()
      .input("id", sql.Int, id)
      .query("UPDATE Cotizaciones SET Estado = 'Enviada' WHERE CotizacionId = @id");
    res.json({ ok: true });

    // Notificar al autorizador1
    ;(async () => {
      try {
        const cotRes = await pool.request().input("id", sql.Int, id).query(`
          SELECT c.Folio, c.TotalConGanancia, c.CreadoPor,
            cl.Nombre AS Cliente, cu.Nombre AS Curso
          FROM Cotizaciones c
          LEFT JOIN Empresas cl ON c.ClienteId = cl.EmpresaId
          LEFT JOIN Cursos cu ON c.CursoId = cu.CursoId
          WHERE c.CotizacionId = @id
        `);
        const cot = cotRes.recordset[0];
        if (!cot) return;
        const emailsAut = await getEmailsDeRol("autorizador1");
        console.log(`📧 Cotización ${cot.Folio} /enviar — autorizadores: ${emailsAut.join(',') || 'ninguno'}`);
        if (emailsAut.length) {
          await sendMail(emailsAut,
            `Nueva cotización ${cot.Folio} requiere su aprobación`,
            emailCotizacionPendiente(cot.Folio, cot.Cliente, cot.Curso, cot.TotalConGanancia, cot.CreadoPor));
          console.log(`✅ Email /enviar enviado a: ${emailsAut.join(',')}`);
        }
      } catch (e) { console.log('❌ Error email /enviar cotización:', e.message); }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/cotizaciones/:id/aprobar", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { rol, nombre } = req.usuario;
    if (rol !== 'autorizador1' && rol !== 'admin') {
      return res.status(403).json({ error: "Solo el autorizador 1 puede aprobar cotizaciones" });
    }
    const { aprobado, comentarios } = req.body;
    const estado = aprobado ? "Aprobada" : "Rechazada";
    const cotRes = await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .query(`SELECT c.Folio, c.TotalConGanancia, c.CreadoPor,
                cl.Nombre AS Cliente, cu.Nombre AS Curso
              FROM Cotizaciones c
              LEFT JOIN Empresas cl ON c.ClienteId = cl.EmpresaId
              LEFT JOIN Cursos cu   ON c.CursoId   = cu.CursoId
              WHERE c.CotizacionId = @id`);
    await pool.request()
      .input("id",           sql.Int,            Number(req.params.id))
      .input("Estado",       sql.NVarChar(50),   estado)
      .input("AprobadoPor",  sql.NVarChar(150),  nombre || null)
      .input("FechaAprobacion", sql.DateTime2,   new Date())
      .input("Comentarios",  sql.NVarChar(1000), comentarios || null)
      .query(`UPDATE Cotizaciones
              SET Estado=@Estado, AprobadoPor=@AprobadoPor,
                  FechaAprobacion=@FechaAprobacion, ComentariosAprobacion=@Comentarios
              WHERE CotizacionId=@id`);
    res.json({ ok: true });

    // Notificar al creador del resultado (sin bloquear la respuesta)
    const cot = cotRes.recordset[0];
    if (cot) {
      getEmailDeUsuario(cot.CreadoPor).then(emails => {
        if (emails.length) {
          console.log(`📧 Notificando resultado cotización ${cot.Folio} a ${cot.CreadoPor}`);
          sendMail(
            emails,
            `Tu cotización ${cot.Folio} fue ${estado.toLowerCase()}`,
            emailCotizacionResuelta(cot.Folio, cot.Cliente, cot.Curso, cot.TotalConGanancia, estado, comentarios, nombre)
          );
        }
      }).catch(() => {});
    }
  } catch (err) { console.log("❌ ERROR APROBAR COTIZACIÓN:", err); res.status(500).json({ error: err.message }); }
});

// ─── ORDENES DE COMPRA ────────────────────────────────────────────────────────
app.get("/api/ordenescompra", autenticar, async (req, res) => {
  try {
    const isAdminView = ['admin', 'autorizador1', 'autorizador2'].includes(req.usuario.rol);
    const isJefeView  = req.usuario.rol === 'jefe_mantenimiento';
    const reqOrd = pool.request();
    let whereExtra = '';
    if (isAdminView) {
      // ve todo
    } else if (isJefeView) {
      // ve solo las OCs creadas por cualquier jefe_mantenimiento
      whereExtra = "AND oc.Creador IN (SELECT Nombre FROM Usuarios WHERE Rol = 'jefe_mantenimiento' AND Activo = 1)";
    } else {
      reqOrd.input("nombre", sql.NVarChar(150), req.usuario.nombre);
      whereExtra = "AND oc.Creador = @nombre";
    }
    const [ordResult, aprobResult] = await Promise.all([
      reqOrd.query(`
        SELECT oc.*, u.Nombre AS UnidadNegocio, p.Nombre AS Proveedor
        FROM OrdenesCompra oc
        INNER JOIN UnidadesNegocio u ON oc.UnidadNegocioId = u.UnidadNegocioId
        INNER JOIN Proveedores p ON oc.ProveedorId = p.ProveedorId
        WHERE oc.Activo = 1 ${whereExtra}
        ORDER BY oc.Fecha DESC, oc.OrdenCompraId DESC
      `),
      pool.request().query(`
        SELECT OrdenCompraId, Paso, Etiqueta, Aprobado, AprobadoPor, FechaAprobacion
        FROM OrdenesCompraAprobaciones ORDER BY OrdenCompraId, Paso
      `),
    ]);
    const aprobMap = {};
    for (const r of aprobResult.recordset) {
      if (!aprobMap[r.OrdenCompraId]) aprobMap[r.OrdenCompraId] = [];
      aprobMap[r.OrdenCompraId].push({
        step: r.Paso, label: r.Etiqueta,
        aprobado: Boolean(r.Aprobado), aprobadoPor: r.AprobadoPor, fecha: r.FechaAprobacion,
      });
    }
    res.json(ordResult.recordset.map((o) => ({ ...o, Aprobaciones: aprobMap[o.OrdenCompraId] || [] })));
  } catch (err) { console.log("❌ ERROR ORDENES DE COMPRA:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.get("/api/ordenescompra/:id", async (req, res) => {
  try {
    const orderResult = await pool.request().input("id", sql.Int, req.params.id).query(`
      SELECT oc.*, u.Nombre AS UnidadNegocio, p.Nombre AS Proveedor
      FROM OrdenesCompra oc
      INNER JOIN UnidadesNegocio u ON oc.UnidadNegocioId = u.UnidadNegocioId
      INNER JOIN Proveedores p ON oc.ProveedorId = p.ProveedorId
      WHERE oc.OrdenCompraId = @id
    `);
    if (!orderResult.recordset.length) return res.status(404).send("Orden de compra no encontrada");
    const lineas = await pool.request().input("id", sql.Int, req.params.id).query(`SELECT * FROM OrdenesCompraLineas WHERE OrdenCompraId = @id ORDER BY OrdenLinea, OrdenCompraLineaId`);
    const aprobaciones = await pool.request().input("id", sql.Int, req.params.id).query(`SELECT * FROM OrdenesCompraAprobaciones WHERE OrdenCompraId = @id ORDER BY Paso`);
    res.json({ ...orderResult.recordset[0], Lineas: lineas.recordset, Aprobaciones: aprobaciones.recordset });
  } catch (err) { console.log("❌ ERROR ORDEN DE COMPRA POR ID:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.post("/api/ordenescompra", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId   = await insertOrderWithDetails(req.body);
    const folio     = generateOrderFolio(orderId);
    const proveedor = req.body.Proveedor|| req.body.proveedor|| "";
    const total     = req.body.Total    || req.body.total    || 0;
    const creador   = req.body.Creador  || req.body.creador  || "";
    res.status(201).json({ id: orderId });
    // Notificaciones async
    Promise.all([
      getEmailsDeRol("autorizador1"),
      getEmailDeUsuario(creador),
    ]).then(([emailsAut, emailsCreador]) => {
      if (emailsAut.length) {
        console.log(`📧 OC ${folio} → autorizador1`);
        sendMail(emailsAut, `Nueva orden ${folio} requiere su autorización`, emailOrdenCreada(folio, proveedor, total));
      }
      if (emailsCreador.length) {
        console.log(`📧 OC ${folio} → creador (${creador})`);
        sendMail(emailsCreador, `Tu orden de compra ${folio} fue registrada y está pendiente de aprobación`,
          emailOCConfirmacion(folio, proveedor, total));
      }
    }).catch(() => {});
  } catch (err) { console.log("❌ ERROR CREAR ORDEN DE COMPRA:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

app.put("/api/ordenescompra/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin')
      return res.status(403).json({ error: 'Sin permisos para editar órdenes de compra' });

    const orderId = Number(req.params.id);
    const { ProveedorId, UnidadNegocioId, Tipo, Destino, Observaciones, ConIva, Total, Subtotal, Iva, LineItems, Proveedor } = req.body;

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      await new sql.Request(transaction)
        .input('id',    sql.Int,           orderId)
        .input('prov',  sql.Int,           Number(ProveedorId))
        .input('un',    sql.Int,           Number(UnidadNegocioId))
        .input('tipo',  sql.NVarChar(50),  Tipo || 'compras')
        .input('dest',  sql.NVarChar(200), Destino || null)
        .input('obs',   sql.NVarChar(sql.MAX), Observaciones || null)
        .input('iva',   sql.Bit,           ConIva ? 1 : 0)
        .input('sub',   sql.Decimal(18,2), Number(Subtotal) || 0)
        .input('ivaM',  sql.Decimal(18,2), Number(Iva) || 0)
        .input('tot',   sql.Decimal(18,2), Number(Total) || 0)
        .query(`UPDATE OrdenesCompra SET
          ProveedorId=@prov, UnidadNegocioId=@un, Tipo=@tipo,
          Destino=@dest, Observaciones=@obs, ConIva=@iva,
          Subtotal=@sub, Iva=@ivaM, Total=@tot,
          Rechazado=0, RechazadoPor=NULL, MotivoRechazo=NULL, FechaRechazo=NULL
          WHERE OrdenCompraId=@id`);

      await new sql.Request(transaction)
        .input('id', sql.Int, orderId)
        .query(`UPDATE OrdenesCompraAprobaciones
                SET Aprobado=0, AprobadoPor=NULL, FechaAprobacion=NULL
                WHERE OrdenCompraId=@id`);

      await new sql.Request(transaction)
        .input('id', sql.Int, orderId)
        .query('DELETE FROM OrdenesCompraLineas WHERE OrdenCompraId=@id');

      for (let i = 0; i < (LineItems || []).length; i++) {
        const l = LineItems[i];
        const cant = Number(l.Cantidad) || 0;
        const pu   = Number(l.PrecioUnitario) || 0;
        await new sql.Request(transaction)
          .input('ocId', sql.Int,           orderId)
          .input('desc', sql.NVarChar(500), l.Descripcion || '')
          .input('cant', sql.Decimal(10,4), cant)
          .input('um',   sql.NVarChar(50),  l.UnidadMedida || '')
          .input('pu',   sql.Decimal(18,4), pu)
          .input('sub',  sql.Decimal(18,2), Number((cant * pu).toFixed(2)))
          .input('pid',  sql.Int,           l.ProductoId || null)
          .input('lin',  sql.Int,           i + 1)
          .query(`INSERT INTO OrdenesCompraLineas
                    (OrdenCompraId,Descripcion,Cantidad,UnidadMedida,PrecioUnitario,Total,ProductoId,OrdenLinea)
                  VALUES(@ocId,@desc,@cant,@um,@pu,@sub,@pid,@lin)`);
      }

      await transaction.commit();
      res.json({ ok: true });

      // Notificar que la OC fue modificada y vuelve a autorización
      const ocRes = await pool.request().input('id', sql.Int, orderId)
        .query('SELECT Folio FROM OrdenesCompra WHERE OrdenCompraId=@id');
      const folio = ocRes.recordset[0]?.Folio || '';
      getEmailsDeRol('autorizador1').then(emails => {
        if (emails.length) sendMail(emails,
          `OC ${folio} modificada — requiere nueva autorización`,
          emailOrdenCreada(folio, Proveedor || '', Total));
      }).catch(() => {});

    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete("/api/ordenescompra/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { rol } = req.usuario;
    if (rol !== 'admin' && rol !== 'autorizador1' && rol !== 'autorizador2') {
      return res.status(403).json({ error: 'Sin permisos para eliminar órdenes de compra' });
    }
    await pool.request()
      .input("id", sql.Int, req.params.id)
      .query("UPDATE dbo.OrdenesCompra SET Activo = 0 WHERE OrdenCompraId = @id");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ELIMINAR OC:", err); res.status(500).json({ error: err.message }); }
});

app.put("/api/ordenescompra/:id", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const result = await updateCatalogItem("OrdenesCompra", "OrdenCompraId", req.params.id, req.body);
    if (result.recordset[0].affected === 0) return res.status(404).send("Orden de compra no encontrada");
    res.sendStatus(204);
  } catch (err) { console.log("❌ ERROR ACTUALIZAR ORDEN DE COMPRA:", err); res.status(500).json({ error: err.message || 'Error interno del servidor' }); }
});

// ─── DASHBOARD ───────────────────────────────────────────────────────────────
app.get("/api/dashboard", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;

    const [statsRes, aprobRes, mesRes, provRes, unidadRes, recientesRes] = await Promise.all([
      // Totales generales
      pool.request().query(`
        SELECT
          COUNT(*) AS Total,
          SUM(CASE WHEN Rechazado=1 THEN 1 ELSE 0 END) AS Rechazadas,
          ISNULL(SUM(Total), 0) AS MontoTotal
        FROM OrdenesCompra
      `),
      // Estado de aprobaciones por orden
      pool.request().query(`
        SELECT oc.OrdenCompraId, oc.Rechazado,
          SUM(CASE WHEN oca.Aprobado=1 THEN 1 ELSE 0 END) AS PasosAprobados,
          COUNT(oca.OrdenCompraAprobacionId)              AS TotalPasos
        FROM OrdenesCompra oc
        LEFT JOIN OrdenesCompraAprobaciones oca ON oc.OrdenCompraId = oca.OrdenCompraId
        GROUP BY oc.OrdenCompraId, oc.Rechazado
      `),
      // Órdenes por mes (últimos 6 meses)
      pool.request().query(`
        SELECT FORMAT(FechaCreacion,'yyyy-MM') AS Mes,
               COUNT(*) AS Total,
               CAST(ISNULL(SUM(Total),0) AS DECIMAL(18,2)) AS Monto
        FROM OrdenesCompra
        WHERE FechaCreacion >= DATEADD(month,-6,GETDATE())
        GROUP BY FORMAT(FechaCreacion,'yyyy-MM')
        ORDER BY Mes
      `),
      // Top 5 proveedores por monto
      pool.request().query(`
        SELECT TOP 5 p.Nombre,
               COUNT(*) AS NumOrdenes,
               CAST(ISNULL(SUM(oc.Total),0) AS DECIMAL(18,2)) AS Monto
        FROM OrdenesCompra oc
        JOIN Proveedores p ON oc.ProveedorId = p.ProveedorId
        GROUP BY p.Nombre ORDER BY Monto DESC
      `),
      // Por unidad de negocio
      pool.request().query(`
        SELECT u.Nombre,
               COUNT(*) AS NumOrdenes,
               CAST(ISNULL(SUM(oc.Total),0) AS DECIMAL(18,2)) AS Monto
        FROM OrdenesCompra oc
        JOIN UnidadesNegocio u ON oc.UnidadNegocioId = u.UnidadNegocioId
        GROUP BY u.Nombre ORDER BY Monto DESC
      `),
      // Últimas 5 órdenes
      pool.request().query(`
        SELECT TOP 5 oc.Folio, oc.Total, oc.Rechazado, oc.FechaCreacion,
               p.Nombre AS Proveedor, oc.Creador
        FROM OrdenesCompra oc
        JOIN Proveedores p ON oc.ProveedorId = p.ProveedorId
        ORDER BY oc.FechaCreacion DESC
      `),
    ]);

    // Calcular pendientes por paso
    let pendientePaso1 = 0, pendientePaso2 = 0, aprobadas = 0;
    for (const r of aprobRes.recordset) {
      if (r.Rechazado) continue;
      if (r.PasosAprobados === 0)                               pendientePaso1++;
      else if (r.PasosAprobados === 1 && r.TotalPasos >= 2)     pendientePaso2++;
      else if (r.TotalPasos > 0 && r.PasosAprobados === r.TotalPasos) aprobadas++;
    }

    const stats = statsRes.recordset[0];
    res.json({
      total:         stats.Total,
      rechazadas:    stats.Rechazadas,
      montoTotal:    stats.MontoTotal,
      pendientePaso1,
      pendientePaso2,
      aprobadas,
      porMes:         mesRes.recordset,
      topProveedores: provRes.recordset,
      porUnidad:      unidadRes.recordset,
      recientes:      recientesRes.recordset,
    });
  } catch (err) {
    console.log("❌ ERROR DASHBOARD:", err);
    res.status(500).json({ error: err.message || "Error al obtener dashboard" });
  }
});

// ─── APROBAR / RECHAZAR ORDEN ─────────────────────────────────────────────────
app.post("/api/ordenescompra/:id/aprobar", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const { paso, aprobador } = req.body;
    if (!paso || !aprobador) return res.status(400).json({ error: "paso y aprobador requeridos" });

    await pool.request()
      .input("orderId", sql.Int, orderId)
      .input("paso", sql.Int, paso)
      .input("aprobador", sql.NVarChar(150), aprobador)
      .query(`UPDATE OrdenesCompraAprobaciones
              SET Aprobado=1, AprobadoPor=@aprobador, FechaAprobacion=SYSUTCDATETIME()
              WHERE OrdenCompraId=@orderId AND Paso=@paso`);

    // Obtener datos de la orden para el email
    const orderRes = await pool.request().input("id", sql.Int, orderId).query(`
      SELECT oc.Folio, oc.Total, oc.Creador, p.Nombre AS Proveedor
      FROM OrdenesCompra oc INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
      WHERE oc.OrdenCompraId=@id
    `);
    const order = orderRes.recordset[0];
    if (order) {
      if (paso === 1) {
        getEmailsDeRol("autorizador2").then((emails) => {
          if (emails.length)
            sendMail(emails, `Orden ${order.Folio} aprobada — requiere su autorización`,
              emailPasoAprobado(order.Folio, order.Proveedor, order.Total, 1));
        }).catch(() => {});
      } else if (paso === 2) {
        getEmailDeUsuario(order.Creador).then((emailsCreador) => {
          if (emailsCreador.length) {
            console.log(`📧 OC ${order.Folio} completamente aprobada → creador (${order.Creador})`);
            sendMail(emailsCreador, `Tu orden de compra ${order.Folio} fue aprobada`,
              emailOCResultado(order.Folio, order.Proveedor, order.Total, true, aprobador, null));
          }
        }).catch(() => {});
      }
    }

    res.json({ ok: true });
  } catch (err) {
    console.log("❌ ERROR APROBAR ORDEN:", err);
    res.status(500).json({ error: err.message || "Error al aprobar" });
  }
});

app.post("/api/ordenescompra/:id/rechazar", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const { aprobador, motivo } = req.body;

    await pool.request()
      .input("id", sql.Int, orderId)
      .input("rechazadoPor", sql.NVarChar(150), aprobador || "")
      .input("motivo", sql.NVarChar(1000), motivo || "")
      .query(`UPDATE OrdenesCompra
              SET Rechazado=1, RechazadoPor=@rechazadoPor, MotivoRechazo=@motivo, FechaRechazo=SYSUTCDATETIME()
              WHERE OrdenCompraId=@id`);

    res.json({ ok: true });

    // Notificar (fire-and-forget — fuera del try/catch principal para evitar "headers already sent")
    ;(async () => {
      try {
        const orderRes = await pool.request().input("id", sql.Int, orderId).query(`
          SELECT oc.Folio, oc.Total, oc.Creador, p.Nombre AS Proveedor
          FROM OrdenesCompra oc INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
          WHERE oc.OrdenCompraId=@id
        `);
        const order = orderRes.recordset[0];
        if (!order) return;
        const emailsCreador = await getEmailDeUsuario(order.Creador);
        if (emailsCreador.length) {
          console.log(`📧 OC ${order.Folio} rechazada → creador (${order.Creador})`);
          sendMail(emailsCreador, `Tu orden de compra ${order.Folio} fue rechazada`,
            emailOCResultado(order.Folio, order.Proveedor, order.Total, false, aprobador, motivo));
        }
      } catch(e) { console.log('Email rechazo OC:', e.message); }
    })();
  } catch (err) {
    console.log("❌ ERROR RECHAZAR ORDEN:", err);
    res.status(500).json({ error: err.message || "Error al rechazar" });
  }
});

// OCs aprobadas y pendientes de recepción (para mantenimiento)
app.get("/api/ordenescompra/pendientes-recepcion", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const rolesPermitidos = ['admin', 'jefe_mantenimiento', 'mantenimiento'];
    if (!rolesPermitidos.includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permisos' });

    const ocsRes = await pool.request().query(`
      SELECT oc.OrdenCompraId, oc.Folio, oc.Fecha, oc.Total, oc.Tipo,
             p.Nombre AS Proveedor
      FROM OrdenesCompra oc
      INNER JOIN Proveedores p ON oc.ProveedorId = p.ProveedorId
      WHERE oc.Activo = 1
        AND ISNULL(oc.Recepcionada, 0) = 0
        AND ISNULL(oc.Rechazado, 0) = 0
        AND (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a
             WHERE a.OrdenCompraId = oc.OrdenCompraId AND a.Aprobado = 0) = 0
        AND (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a
             WHERE a.OrdenCompraId = oc.OrdenCompraId) > 0
      ORDER BY oc.Fecha DESC
    `);

    const ocs = ocsRes.recordset;
    if (!ocs.length) return res.json([]);

    const ids = ocs.map(o => o.OrdenCompraId).join(',');
    const lineasRes = await pool.request().query(`
      SELECT l.OrdenCompraLineaId, l.OrdenCompraId, l.Descripcion, l.Cantidad,
             l.ProductoId, i.NombreProducto, i.UnidadMedida
      FROM OrdenesCompraLineas l
      LEFT JOIN Inventario i ON l.ProductoId = i.ProductoId
      WHERE l.OrdenCompraId IN (${ids})
      ORDER BY l.OrdenCompraId, l.OrdenLinea, l.OrdenCompraLineaId
    `);

    const lineasMap = {};
    for (const l of lineasRes.recordset) {
      if (!lineasMap[l.OrdenCompraId]) lineasMap[l.OrdenCompraId] = [];
      lineasMap[l.OrdenCompraId].push(l);
    }
    res.json(ocs.map(o => ({ ...o, Lineas: lineasMap[o.OrdenCompraId] || [] })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── RECEPCIÓN DE ORDEN DE COMPRA ────────────────────────────────────────────
app.post("/api/ordenescompra/:id/recepcion", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const { lineas, recibidoPor } = req.body; // lineas: [{lineaId, cantidadRecibida, productoId}]
    if (!Array.isArray(lineas) || !lineas.length)
      return res.status(400).json({ error: "Se requiere el arreglo de lineas" });

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      for (const l of lineas) {
        const cant = Number(l.cantidadRecibida || 0);
        await new sql.Request(transaction)
          .input("cant", sql.Decimal(10,2), cant)
          .input("lid",  sql.Int, Number(l.lineaId))
          .query("UPDATE OrdenesCompraLineas SET CantidadRecibida=@cant WHERE OrdenCompraLineaId=@lid");

        if (l.productoId && cant > 0) {
          const prodRes = await new sql.Request(transaction)
            .input("pid", sql.Int, Number(l.productoId))
            .query("SELECT CantidadReal FROM Inventario WHERE ProductoId=@pid");
          if (prodRes.recordset.length) {
            const anterior = Number(prodRes.recordset[0].CantidadReal);
            const nueva    = anterior + cant;
            await new sql.Request(transaction)
              .input("pid",  sql.Int,          Number(l.productoId))
              .input("cant", sql.Decimal(10,2), nueva)
              .query("UPDATE Inventario SET CantidadReal=@cant WHERE ProductoId=@pid");
            await new sql.Request(transaction)
              .input("pid",  sql.Int,          Number(l.productoId))
              .input("cant", sql.Decimal(10,2), cant)
              .input("ant",  sql.Decimal(10,2), anterior)
              .input("ocId", sql.Int,           orderId)
              .input("usr",  sql.NVarChar(150), recibidoPor || "")
              .query(`INSERT INTO InventarioMovimientos
                        (ProductoId,TipoMovimiento,Cantidad,CantidadAnterior,OrdenCompraId,Usuario)
                      VALUES(@pid,'ingreso',@cant,@ant,@ocId,@usr)`);
          }
        }
      }
      await new sql.Request(transaction)
        .input("id",  sql.Int,          orderId)
        .input("por", sql.NVarChar(150), recibidoPor || "")
        .query("UPDATE OrdenesCompra SET Recepcionada=1, FechaRecepcion=SYSUTCDATETIME(), RecibidoPor=@por WHERE OrdenCompraId=@id");
      await transaction.commit();
      res.json({ ok: true });
    } catch (err) {
      await transaction.rollback();
      throw err;
    }
  } catch (err) {
    console.log("❌ ERROR RECEPCIÓN OC:", err);
    res.status(500).json({ error: err.message || "Error al registrar recepción" });
  }
});

// ─── ÁREAS DE CONSUMO ─────────────────────────────────────────────────────────
app.get("/api/areas-consumo", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query("SELECT * FROM AreasConsumo WHERE Activo=1 ORDER BY Nombre");
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/areas-consumo", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre } = req.body;
    if (!Nombre?.trim()) return res.status(400).json({ error: "Nombre requerido" });
    const r = await pool.request()
      .input("n", sql.NVarChar(200), Nombre.trim())
      .query("INSERT INTO AreasConsumo (Nombre) OUTPUT INSERTED.AreaConsumoId VALUES (@n)");
    res.json({ AreaConsumoId: r.recordset[0].AreaConsumoId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/api/areas-consumo/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre } = req.body;
    await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .input("n",  sql.NVarChar(200), Nombre?.trim() || "")
      .query("UPDATE AreasConsumo SET Nombre=@n WHERE AreaConsumoId=@id");
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete("/api/areas-consumo/:id", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .query("UPDATE AreasConsumo SET Activo=0 WHERE AreaConsumoId=@id");
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── CONSUMOS DE LIMPIEZA ────────────────────────────────────────────────────
app.get("/api/consumos", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const soloMios = !['admin', 'jefe_mantenimiento'].includes(req.usuario.rol);
    const req2 = pool.request();
    if (soloMios) req2.input("usr", sql.NVarChar(150), req.usuario.nombre);
    const r = await req2.query(`
      SELECT c.ConsumoId, c.Cantidad, c.Usuario, c.Observaciones, c.Fecha,
             i.NombreProducto, i.UnidadMedida,
             a.Nombre AS Area
      FROM ConsumosLimpieza c
      INNER JOIN Inventario i ON c.ProductoId = i.ProductoId
      LEFT JOIN  AreasConsumo a ON c.AreaConsumoId = a.AreaConsumoId
      ${soloMios ? "WHERE c.Usuario = @usr" : ""}
      ORDER BY c.Fecha DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/api/consumos", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { productoId, areaConsumoId, cantidad, observaciones } = req.body;
    const cant = Number(cantidad);
    if (!productoId || !cant || cant <= 0)
      return res.status(400).json({ error: "productoId y cantidad requeridos" });

    const transaction = new sql.Transaction(pool);
    await transaction.begin();
    try {
      const prodRes = await new sql.Request(transaction)
        .input("pid", sql.Int, Number(productoId))
        .query("SELECT CantidadReal FROM Inventario WHERE ProductoId=@pid");
      if (!prodRes.recordset.length) { await transaction.rollback(); return res.status(404).json({ error: "Producto no encontrado" }); }
      const anterior = Number(prodRes.recordset[0].CantidadReal);
      if (anterior < cant) { await transaction.rollback(); return res.status(400).json({ error: "Stock insuficiente" }); }
      const nueva = anterior - cant;

      await new sql.Request(transaction)
        .input("pid",  sql.Int,          Number(productoId))
        .input("cant", sql.Decimal(10,2), nueva)
        .query("UPDATE Inventario SET CantidadReal=@cant WHERE ProductoId=@pid");

      await new sql.Request(transaction)
        .input("pid",  sql.Int,          Number(productoId))
        .input("aid",  sql.Int,          areaConsumoId ? Number(areaConsumoId) : null)
        .input("cant", sql.Decimal(10,2), cant)
        .input("usr",  sql.NVarChar(150), req.usuario.nombre)
        .input("obs",  sql.NVarChar(500), observaciones || null)
        .query(`INSERT INTO ConsumosLimpieza (ProductoId, AreaConsumoId, Cantidad, Usuario, Observaciones)
                VALUES (@pid, @aid, @cant, @usr, @obs)`);

      await new sql.Request(transaction)
        .input("pid",  sql.Int,          Number(productoId))
        .input("cant", sql.Decimal(10,2), cant)
        .input("ant",  sql.Decimal(10,2), anterior)
        .input("usr",  sql.NVarChar(150), req.usuario.nombre)
        .query(`INSERT INTO InventarioMovimientos (ProductoId,TipoMovimiento,Cantidad,CantidadAnterior,Usuario)
                VALUES (@pid,'consumo',@cant,@ant,@usr)`);

      await transaction.commit();
      res.json({ ok: true, stockNuevo: nueva });
    } catch (err) { await transaction.rollback(); throw err; }
  } catch (err) {
    console.log("❌ ERROR CONSUMO:", err);
    res.status(500).json({ error: err.message || "Error al registrar consumo" });
  }
});

// ─── PDF ORDEN DE COMPRA ──────────────────────────────────────────────────────
const PDFDocument = require("pdfkit");

// Constantes institucionales del documento
const PDF_DOC_NO    = "FGA01-03";
const PDF_DOC_REV   = "2";
const PDF_DOC_FECHA = "10-Ago-2026";
const PDF_EMPRESA   = "UNIVERSIDAD DE AUTOTRANSPORTE SC";
const PDF_DIRECCION = "CARRETERA A COLOMBIA 2080, COL. ANDRES CABALLERO MORENO AGROP, ESCOBEDO, N.L. CP 66080";
const PDF_LOGO_PATH = path.join(__dirname, "imagenes", "UDAT_Sello-04.png");

function fmtMXN(val) {
  return "$" + Number(val || 0).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Dibuja una celda con fondo, borde y texto (coordenadas absolutas, sin emojis)
function pdfCell(doc, x, y, w, h, opts) {
  const o = opts || {};
  if (o.fill) { doc.save().rect(x, y, w, h).fill(o.fill).restore(); }
  if (o.border !== false) { doc.save().rect(x, y, w, h).lineWidth(0.4).stroke("#aaaaaa").restore(); }
  const txt = o.text !== undefined && o.text !== null ? String(o.text).trim() : "";
  if (txt) {
    const size = o.size || 9;
    const ty   = y + Math.max(2, (h - size * 1.3) / 2);
    doc.save()
      .rect(x + 1, y + 1, w - 2, h - 2).clip()
      .font(o.bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(size).fillColor(o.color || "#111827")
      .text(txt, x + (o.pad || 5), ty, { width: w - (o.pad || 5) * 2, align: o.align || "left", lineBreak: false })
      .restore();
  }
}

app.get("/api/ordenescompra/:id/pdf", async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);

    const [orderRes, lineasRes, aprobRes] = await Promise.all([
      pool.request().input("id", sql.Int, orderId).query(`
        SELECT oc.*, u.Nombre AS UnidadNegocio, p.Nombre AS Proveedor
        FROM OrdenesCompra oc
        INNER JOIN UnidadesNegocio u ON oc.UnidadNegocioId=u.UnidadNegocioId
        INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
        WHERE oc.OrdenCompraId=@id`),
      pool.request().input("id", sql.Int, orderId)
        .query("SELECT * FROM OrdenesCompraLineas WHERE OrdenCompraId=@id ORDER BY OrdenLinea, OrdenCompraLineaId"),
      pool.request().input("id", sql.Int, orderId)
        .query("SELECT * FROM OrdenesCompraAprobaciones WHERE OrdenCompraId=@id ORDER BY Paso"),
    ]);

    if (!orderRes.recordset.length) return res.status(404).send("Orden no encontrada");
    const order  = orderRes.recordset[0];
    const lineas = lineasRes.recordset;
    const aprobs = aprobRes.recordset;

    const fechaOrden = order.Fecha
      ? new Date(order.Fecha).toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" })
      : "—";

    const doc = new PDFDocument({ size: "LETTER", margin: 0, bufferPages: true });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${order.Folio}.pdf"`);
    doc.pipe(res);

    const ML = 40, CW = 532;
    let y = 40;

    // ── ENCABEZADO INSTITUCIONAL ────────────────────────────────────────────
    const HDR_H = 62, LOGO_W = 82, META_W = 132, TITLE_W = CW - LOGO_W - META_W;

    pdfCell(doc, ML, y, LOGO_W, HDR_H, { fill: "#ffffff", border: true });
    try {
      const fs = require("fs");
      if (fs.existsSync(PDF_LOGO_PATH)) {
        doc.image(PDF_LOGO_PATH, ML + 6, y + 8, { fit: [LOGO_W - 12, HDR_H - 16], align: "center", valign: "center" });
      } else {
        doc.font("Helvetica-Bold").fontSize(13).fillColor("#1e3a8a")
          .text("UDAT", ML, y + HDR_H / 2 - 8, { width: LOGO_W, align: "center" });
      }
    } catch (_) {
      doc.font("Helvetica-Bold").fontSize(13).fillColor("#1e3a8a")
        .text("UDAT", ML, y + HDR_H / 2 - 8, { width: LOGO_W, align: "center" });
    }

    pdfCell(doc, ML + LOGO_W, y, TITLE_W, HDR_H, {
      text: "Orden de compra", size: 15, bold: true, align: "center",
    });

    const MH = HDR_H / 3, MX = ML + LOGO_W + TITLE_W;
    [[PDF_DOC_NO, "No."], [PDF_DOC_REV, "Rev."], [PDF_DOC_FECHA, "Fecha"]].forEach(([val, lbl], i) => {
      pdfCell(doc, MX, y + MH * i, META_W, MH, { fill: "#f3f4f6" });
      doc.font("Helvetica").fontSize(8).fillColor("#6b7280")
        .text(lbl, MX + 6, y + MH * i + MH / 2 - 5, { width: 38, lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#111827")
        .text(val, MX + 46, y + MH * i + MH / 2 - 5, { width: META_W - 52, lineBreak: false });
    });
    y += HDR_H;

    // ── EMPRESA + ADQUISICIONES ─────────────────────────────────────────────
    const INFO_H = 62, ADQ_W = 192, INFO_W = CW - ADQ_W;
    pdfCell(doc, ML, y, INFO_W, INFO_H, { fill: "#ffffff" });
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#1e293b")
      .text(PDF_EMPRESA, ML + 6, y + 9, { width: INFO_W - 12, lineBreak: false });
    doc.font("Helvetica").fontSize(7.5).fillColor("#475569")
      .text(PDF_DIRECCION, ML + 6, y + 23, { width: INFO_W - 12 });

    const AX = ML + INFO_W, ADQ_ROW = (INFO_H - 18) / 2;
    pdfCell(doc, AX, y, ADQ_W, 18, { fill: "#dbeafe", text: "** Datos a llenar por Adquisiciones", size: 7.5, bold: true, align: "center" });
    [["Folio", order.Folio || ""], ["Unidad de Negocio", order.UnidadNegocio || ""]].forEach(([lbl, val], i) => {
      pdfCell(doc, AX,              y + 18 + ADQ_ROW * i, ADQ_W / 2, ADQ_ROW, { fill: "#fef9c3", text: lbl, size: 8, bold: true, align: "center" });
      pdfCell(doc, AX + ADQ_W / 2, y + 18 + ADQ_ROW * i, ADQ_W / 2, ADQ_ROW, { fill: "#fef9c3", text: val, size: 8, align: "center" });
    });
    y += INFO_H;

    // ── PROVEEDOR / CREADO POR / FECHA ──────────────────────────────────────
    const ROW_H = 22, LBL_W = 95;
    pdfCell(doc, ML, y, LBL_W, ROW_H, { fill: "#f3f4f6", text: "PROVEEDOR:", bold: true, size: 9 });
    pdfCell(doc, ML + LBL_W, y, CW - LBL_W - 130, ROW_H, { text: order.Proveedor || "—", size: 9 });
    pdfCell(doc, ML + CW - 130, y, 52, ROW_H, { fill: "#f3f4f6", text: "FECHA", bold: true, size: 9, align: "center" });
    pdfCell(doc, ML + CW - 78,  y, 78, ROW_H, { text: fechaOrden, size: 9, align: "center" });
    y += ROW_H;

    pdfCell(doc, ML, y, LBL_W, ROW_H, { fill: "#f3f4f6", text: "CREADO POR:", bold: true, size: 9 });
    pdfCell(doc, ML + LBL_W, y, CW - LBL_W, ROW_H, { text: order.Creador || "—", size: 9 });
    y += ROW_H;

    // ── TABLA DE PARTIDAS ───────────────────────────────────────────────────
    const COLS = [
      { label: "Cantidad",         w: 56,  align: "center" },
      { label: "Descripcion",      w: 0,   align: "left"   },
      { label: "Unidad de medida", w: 82,  align: "center" },
      { label: "Precio Unitario",  w: 84,  align: "right"  },
      { label: "Subtotal",         w: 84,  align: "right"  },
    ];
    COLS[1].w = CW - COLS.reduce((s, c) => s + c.w, 0);

    let cx = ML;
    COLS.forEach((col) => {
      pdfCell(doc, cx, y, col.w, 20, { fill: "#1e3a8a", text: col.label, size: 8, bold: true, align: col.align, color: "#ffffff" });
      cx += col.w;
    });
    y += 20;

    const dataLineas = lineas.filter((l) => l.Descripcion);
    const totalRows  = Math.max(dataLineas.length, 8);
    for (let i = 0; i < totalRows; i++) {
      const l = dataLineas[i];
      const subtotal = l ? (Number(l.Cantidad || 0) * Number(l.PrecioUnitario || 0)) : null;
      const rowFill  = i % 2 === 0 ? "#ffffff" : "#f8fafc";
      const vals = l ? [l.Cantidad || "", l.Descripcion, l.UnidadMedida || "", fmtMXN(l.PrecioUnitario), fmtMXN(subtotal)] : ["", "", "", "", ""];
      cx = ML;
      COLS.forEach((col, ci) => {
        pdfCell(doc, cx, y, col.w, 18, { fill: rowFill, text: vals[ci], size: 8.5, align: col.align });
        cx += col.w;
      });
      y += 18;
    }

    // ── TOTALES ─────────────────────────────────────────────────────────────
    y += 4;
    const TOT_LBL = CW - 100, TOT_VAL = 100;
    [
      { lbl: "SUBTOTAL", val: fmtMXN(order.Subtotal), bg: "#f9fafb", fg: "#111827", bold: false },
      { lbl: order.ConIva !== false ? "IVA 16%" : "Sin IVA", val: order.ConIva !== false ? fmtMXN(order.Iva) : "—", bg: "#f9fafb", fg: order.ConIva !== false ? "#111827" : "#9ca3af", bold: false },
      { lbl: "TOTAL",    val: fmtMXN(order.Total),     bg: "#1e3a8a", fg: "#ffffff", bold: true  },
    ].forEach(({ lbl, val, bg, fg, bold }) => {
      pdfCell(doc, ML, y, TOT_LBL, 20, { fill: bg, text: lbl, size: 9, bold, align: "right", color: fg });
      pdfCell(doc, ML + TOT_LBL, y, TOT_VAL, 20, { fill: bg, text: val, size: 9, bold, align: "right", color: fg });
      y += 20;
    });

    // ── OBSERVACIONES ───────────────────────────────────────────────────────
    if (order.Observaciones) {
      y += 8;
      pdfCell(doc, ML, y, CW, 28, { fill: "#f8fafc" });
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#374151")
        .text("Observaciones:", ML + 6, y + 7, { width: 92, lineBreak: false });
      doc.font("Helvetica").fontSize(8).fillColor("#374151")
        .text(order.Observaciones, ML + 102, y + 7, { width: CW - 108 });
      y += 28;
    }

    // ── FLUJO DE APROBACION ─────────────────────────────────────────────────
    y += 16;
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#1e3a8a").text("FLUJO DE APROBACION", ML, y);
    y += 14;

    const AP_COLS = [CW * 0.30, CW * 0.26, CW * 0.22, CW * 0.22];
    ["Etapa", "Responsable", "Estado", "Fecha"].forEach((h, i) => {
      const ax = ML + AP_COLS.slice(0, i).reduce((s, v) => s + v, 0);
      pdfCell(doc, ax, y, AP_COLS[i], 20, { fill: "#1e3a8a", text: h, size: 8, bold: true, align: "center", color: "#ffffff" });
    });
    y += 20;

    aprobs.filter((a) => a.Paso === 1).forEach((a) => {
      const aprobado = Boolean(a.Aprobado);
      const bg = order.Rechazado && !aprobado ? "#fee2e2" : aprobado ? "#f0fdf4" : "#fffbeb";
      const estadoTxt   = order.Rechazado && !aprobado ? "Rechazado" : aprobado ? "Aprobado" : "Pendiente";
      const estadoColor = order.Rechazado && !aprobado ? "#b91c1c" : aprobado ? "#15803d" : "#92400e";
      const responsable = aprobado ? (a.AprobadoPor || "—") : order.Rechazado ? (order.RechazadoPor || "—") : "—";
      const fecha = a.FechaAprobacion ? new Date(a.FechaAprobacion).toLocaleDateString("es-MX") : "—";
      [a.Etiqueta || ("Paso " + a.Paso), responsable, estadoTxt, fecha].forEach((val, i) => {
        const ax = ML + AP_COLS.slice(0, i).reduce((s, v) => s + v, 0);
        pdfCell(doc, ax, y, AP_COLS[i], 20, { fill: bg, text: val, size: 8, align: "center", color: i === 2 ? estadoColor : "#111827", bold: i === 2 });
      });
      y += 20;
    });

    if (order.Rechazado && order.MotivoRechazo) {
      y += 4;
      pdfCell(doc, ML, y, CW, 20, { fill: "#fee2e2", text: "Motivo de rechazo: " + order.MotivoRechazo, size: 8, color: "#b91c1c" });
      y += 20;
    }

    // ── FIRMAS ──────────────────────────────────────────────────────────────
    y += 20;
    const FW = CW / 2;
    const aprobacion1 = aprobs.find((a) => a.Paso === 1);
    [
      { rol: "SOLICITA", nombre: order.Creador || "",            cargo: "Solicitante"     },
      { rol: "AUTORIZA", nombre: aprobacion1?.AprobadoPor || "", cargo: "Administracion"  },
    ].forEach((f, i) => {
      const fx = ML + FW * i;
      doc.save().rect(fx + 6, y, FW - 12, 70).lineWidth(0.4).stroke("#cccccc").restore();
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#1e3a8a")
        .text(f.rol, fx + 6, y + 5, { width: FW - 12, align: "center", lineBreak: false });
      doc.save().moveTo(fx + 16, y + 46).lineTo(fx + FW - 16, y + 46).lineWidth(0.6).stroke("#374151").restore();
      doc.font("Helvetica").fontSize(8).fillColor("#111827")
        .text(f.nombre || "—", fx + 6, y + 49, { width: FW - 12, align: "center", lineBreak: false });
      doc.font("Helvetica").fontSize(7.5).fillColor("#6b7280")
        .text(f.cargo, fx + 6, y + 60, { width: FW - 12, align: "center", lineBreak: false });
    });

    doc.end();
  } catch (err) {
    console.log("ERROR PDF:", err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message || "Error generando PDF" });
  }
});

// ─── FACTURA ─────────────────────────────────────────────────────────────────
app.post("/api/ordenescompra/:id/factura", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const { fechaFactura, monto, observaciones } = req.body;
    if (!fechaFactura) return res.status(400).json({ error: "fechaFactura requerida" });
    const r = await pool.request()
      .input("orderId", sql.Int, orderId)
      .input("fecha", sql.Date, new Date(fechaFactura))
      .input("monto", sql.Decimal(18,2), Number(monto) || 0)
      .input("obs", sql.NVarChar(2000), observaciones || null)
      .input("reg", sql.NVarChar(150), req.usuario?.nombre || null)
      .query(`
        MERGE dbo.OrdenesCompraFacturas AS t
        USING (SELECT @orderId AS OrdenCompraId) AS s ON t.OrdenCompraId = s.OrdenCompraId
        WHEN MATCHED THEN
          UPDATE SET FechaFactura=@fecha, Monto=@monto,
                     Observaciones=@obs, RegistradoPor=@reg, FechaRegistro=SYSUTCDATETIME()
        WHEN NOT MATCHED THEN
          INSERT (OrdenCompraId,NumeroFactura,FechaFactura,Monto,Observaciones,RegistradoPor)
          VALUES (@orderId,
                  'FAC-' + RIGHT('000' + CAST((SELECT COUNT(*)+1 FROM dbo.OrdenesCompraFacturas) AS VARCHAR(10)), 3),
                  @fecha,@monto,@obs,@reg)
        OUTPUT inserted.FacturaId, inserted.NumeroFactura;
      `);
    res.json({ facturaId: r.recordset[0]?.FacturaId, numeroFactura: r.recordset[0]?.NumeroFactura });
  } catch (err) {
    console.log("❌ ERROR FACTURA:", err);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/ordenescompra/:id/factura", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .query("SELECT * FROM dbo.OrdenesCompraFacturas WHERE OrdenCompraId=@id");
    res.json(r.recordset[0] || null);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── FACTURA — SUBIR ARCHIVO ──────────────────────────────────────────────────
app.post("/api/ordenescompra/:id/factura/archivo", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const slot = Number(req.query.slot) || 1;
    const { archivoBase64, archivoNombre } = req.body;
    if (!archivoBase64 || !archivoNombre)
      return res.status(400).json({ error: "archivoBase64 y archivoNombre requeridos" });

    const nameCol    = slot === 3 ? "Archivo3Nombre"    : slot === 2 ? "Archivo2Nombre"    : "ArchivoNombre";
    const contentCol = slot === 3 ? "Archivo3Contenido" : slot === 2 ? "Archivo2Contenido" : "ArchivoContenido";
    const base64Data = archivoBase64.replace(/^data:[^;]+;base64,/, "");
    const buffer = Buffer.from(base64Data, "base64");

    await pool.request()
      .input("id", sql.Int, orderId)
      .input("nombre", sql.NVarChar(500), archivoNombre)
      .input("contenido", sql.VarBinary(sql.MAX), buffer)
      .query(`UPDATE dbo.OrdenesCompraFacturas SET ${nameCol}=@nombre, ${contentCol}=@contenido WHERE OrdenCompraId=@id`);

    res.json({ ok: true, archivoNombre });
  } catch (err) {
    console.log("❌ ERROR SUBIR ARCHIVO FACTURA:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─── FACTURA — DESCARGAR ARCHIVO ──────────────────────────────────────────────
app.get("/api/ordenescompra/:id/factura/archivo", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const slot = Number(req.query.slot) || 1;
    const nameCol    = slot === 3 ? "Archivo3Nombre"    : slot === 2 ? "Archivo2Nombre"    : "ArchivoNombre";
    const contentCol = slot === 3 ? "Archivo3Contenido" : slot === 2 ? "Archivo2Contenido" : "ArchivoContenido";

    const r = await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .query(`SELECT ${nameCol} AS ArchivoNombre, ${contentCol} AS ArchivoContenido FROM dbo.OrdenesCompraFacturas WHERE OrdenCompraId=@id`);
    const row = r.recordset[0];
    if (!row?.ArchivoContenido) return res.status(404).json({ error: "No hay archivo adjunto" });

    const ext = path.extname(row.ArchivoNombre || "").toLowerCase();
    const mimeMap = { ".pdf": "application/pdf", ".xml": "application/xml",
      ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };
    const mime = mimeMap[ext] || "application/octet-stream";

    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(row.ArchivoNombre || "factura")}"`);
    res.send(row.ArchivoContenido);
  } catch (err) {
    console.log("❌ ERROR DESCARGAR ARCHIVO FACTURA:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─── SOLICITUD DE FONDOS ──────────────────────────────────────────────────────
app.post("/api/ordenescompra/:id/solicitud-fondos", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const {
      monto, concepto, terminal, fechaPago, formaPago, moneda, entregarA,
      nombreBanco, ciudad, estado, pais, numSucursal, nombreSucursal,
      swift, numCuenta, claveInterbancaria, aea,
    } = req.body;

    // Obtener facturaId si existe
    const facRes = await pool.request().input("id", sql.Int, orderId)
      .query("SELECT FacturaId FROM dbo.OrdenesCompraFacturas WHERE OrdenCompraId=@id");
    const facturaId = facRes.recordset[0]?.FacturaId || null;

    const r = await pool.request()
      .input("orderId",   sql.Int,           orderId)
      .input("facturaId", sql.Int,           facturaId)
      .input("monto",     sql.Decimal(18,2), Number(monto) || 0)
      .input("concepto",  sql.NVarChar(2000),concepto || null)
      .input("creador",   sql.NVarChar(150), req.usuario?.nombre || null)
      .input("terminal",  sql.NVarChar(100), terminal || null)
      .input("fechaPago", sql.Date,          fechaPago ? new Date(fechaPago) : null)
      .input("formaPago", sql.NVarChar(20),  formaPago || null)
      .input("moneda",    sql.NVarChar(20),  moneda || null)
      .input("entregarA", sql.NVarChar(20),  entregarA || null)
      .input("banco",     sql.NVarChar(200), nombreBanco || null)
      .input("ciudad",    sql.NVarChar(100), ciudad || null)
      .input("estadoBanco", sql.NVarChar(100), estado || null)
      .input("pais",      sql.NVarChar(100), pais || null)
      .input("numSuc",    sql.NVarChar(100), numSucursal || null)
      .input("nomSuc",    sql.NVarChar(200), nombreSucursal || null)
      .input("swift",     sql.NVarChar(50),  swift || null)
      .input("numCuenta", sql.NVarChar(100), numCuenta || null)
      .input("clabe",     sql.NVarChar(100), claveInterbancaria || null)
      .input("aea",       sql.NVarChar(100), aea || null)
      .query(`
        DECLARE @nextFolio NVARCHAR(50);
        SELECT @nextFolio = 'SF-' + RIGHT('000000' + CAST(COUNT(*)+1 AS VARCHAR(10)), 6)
        FROM dbo.SolicitudesFondos;

        MERGE dbo.SolicitudesFondos AS t
        USING (SELECT @orderId AS OrdenCompraId) AS s ON t.OrdenCompraId = s.OrdenCompraId
        WHEN MATCHED THEN
          UPDATE SET Monto=@monto, Concepto=@concepto, Terminal=@terminal,
                     FechaPago=@fechaPago, FormaPago=@formaPago, Moneda=@moneda,
                     EntregarA=@entregarA, NombreBanco=@banco, Ciudad=@ciudad,
                     EstadoBanco=@estadoBanco, Pais=@pais, NumSucursal=@numSuc, NombreSucursal=@nomSuc,
                     Swift=@swift, NumCuenta=@numCuenta, ClaveInterbancaria=@clabe, AEA=@aea
        WHEN NOT MATCHED THEN
          INSERT (OrdenCompraId,FacturaId,Folio,Monto,Concepto,CreadoPor,Terminal,
                  FechaPago,FormaPago,Moneda,EntregarA,NombreBanco,Ciudad,EstadoBanco,Pais,
                  NumSucursal,NombreSucursal,Swift,NumCuenta,ClaveInterbancaria,AEA)
          VALUES (@orderId,@facturaId,@nextFolio,@monto,@concepto,@creador,@terminal,
                  @fechaPago,@formaPago,@moneda,@entregarA,@banco,@ciudad,@estadoBanco,@pais,
                  @numSuc,@nomSuc,@swift,@numCuenta,@clabe,@aea)
        OUTPUT inserted.SolicitudId, inserted.Folio;
      `);
    const row = r.recordset[0];
    res.json({ solicitudId: row?.SolicitudId, folio: row?.Folio });
  } catch (err) {
    console.log("❌ ERROR SOLICITUD FONDOS:", err);
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/ordenescompra/:id/solicitud-fondos", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .input("id", sql.Int, Number(req.params.id))
      .query("SELECT * FROM dbo.SolicitudesFondos WHERE OrdenCompraId=@id");
    res.json(r.recordset[0] || null);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── PDF SOLICITUD DE FONDOS ──────────────────────────────────────────────────
function numToLetras(monto) {
  const n = Math.round(Number(monto || 0) * 100);
  const pesos = Math.floor(n / 100), centavos = n % 100;
  const ones = ['','UN','DOS','TRES','CUATRO','CINCO','SEIS','SIETE','OCHO','NUEVE',
    'DIEZ','ONCE','DOCE','TRECE','CATORCE','QUINCE','DIECISEIS','DIECISIETE','DIECIOCHO','DIECINUEVE'];
  const tens = ['','','VEINTE','TREINTA','CUARENTA','CINCUENTA','SESENTA','SETENTA','OCHENTA','NOVENTA'];
  const hunds = ['','CIENTO','DOSCIENTOS','TRESCIENTOS','CUATROCIENTOS','QUINIENTOS','SEISCIENTOS','SETECIENTOS','OCHOCIENTOS','NOVECIENTOS'];
  function g3(v) {
    if (v === 0) return ''; if (v === 100) return 'CIEN';
    let s = '';
    if (v >= 100) { s = hunds[Math.floor(v/100)] + ' '; v %= 100; }
    if (v >= 20) { s += tens[Math.floor(v/10)]; if (v%10) s += ' Y ' + ones[v%10]; }
    else if (v > 0) s += ones[v];
    return s.trim();
  }
  if (pesos === 0) return `CERO PESOS ${String(centavos).padStart(2,'0')}/100 M.N.`;
  let r = '';
  const M = Math.floor(pesos/1000000); if (M) r += (M===1?'UN MILLON':g3(M)+' MILLONES') + ' ';
  const K = Math.floor((pesos%1000000)/1000); if (K) r += (K===1?'MIL':g3(K)+' MIL') + ' ';
  const U = pesos%1000; if (U) r += g3(U);
  return `${r.trim()} PESOS ${String(centavos).padStart(2,'0')}/100 M.N.`;
}

app.get("/api/ordenescompra/:id/solicitud-fondos/pdf", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const [sfRes, orderRes] = await Promise.all([
      pool.request().input("id", sql.Int, orderId)
        .query("SELECT * FROM dbo.SolicitudesFondos WHERE OrdenCompraId=@id"),
      pool.request().input("id", sql.Int, orderId)
        .query(`SELECT oc.Creador, u.Nombre AS UnidadNegocio, p.Nombre AS Proveedor
                FROM OrdenesCompra oc
                INNER JOIN UnidadesNegocio u ON oc.UnidadNegocioId=u.UnidadNegocioId
                INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
                WHERE oc.OrdenCompraId=@id`),
    ]);
    if (!sfRes.recordset.length) return res.status(404).send("Solicitud de fondos no encontrada");
    const sf = sfRes.recordset[0];
    const order = orderRes.recordset[0] || {};

    const fechaSF = sf.FechaPago ? new Date(sf.FechaPago) : new Date();
    const MESES_L = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
    const DIAS_L  = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
    const fechaLarga = `${DIAS_L[fechaSF.getDay()]}, ${fechaSF.getDate()} de ${MESES_L[fechaSF.getMonth()]} de ${fechaSF.getFullYear()}`;
    const dia  = String(fechaSF.getDate()).padStart(2,'0');
    const mes  = String(fechaSF.getMonth()+1).padStart(2,'0');
    const anio = String(fechaSF.getFullYear());

    const formaPago = (sf.FormaPago || 'TRANSFERENCIA').toUpperCase();
    const moneda    = (sf.Moneda || 'MN').toUpperCase();
    const entregarA = (sf.EntregarA || 'BENEFICIARIO').toUpperCase();
    const fs2 = require("fs");

    const doc = new PDFDocument({ size: "LETTER", margin: 0, bufferPages: true });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="SF-${sf.Folio || orderId}.pdf"`);
    doc.pipe(res);

    const ML = 40, CW = 532;
    let y = 38;

    // ── LOGO + TÍTULOS ────────────────────────────────────────────────────────
    const LOGO_W = 88, META_W = 100, TITLE_W = CW - LOGO_W - META_W, HDR_H = 52;
    pdfCell(doc, ML, y, LOGO_W, HDR_H, { fill: "#ffffff", border: true });
    try { if (fs2.existsSync(PDF_LOGO_PATH)) doc.image(PDF_LOGO_PATH, ML+4, y+8, { fit:[LOGO_W-8,HDR_H-16], align:"center", valign:"center" }); } catch(_){}
    pdfCell(doc, ML+LOGO_W, y, TITLE_W, HDR_H/2, { fill:"#ffffff", text: PDF_EMPRESA, size:9.5, bold:true, align:"center" });
    pdfCell(doc, ML+LOGO_W, y+HDR_H/2, TITLE_W, HDR_H/2, { fill:"#dbeafe", text:"SOLICITUD DE FONDOS", size:11, bold:true, align:"center", color:"#1e40af" });
    const MX = ML+LOGO_W+TITLE_W, MH = HDR_H/3;
    [["FGA01-04","No."],["1","Rev."],["10-Ago-2026","Fecha"]].forEach(([v,l],i)=>{
      pdfCell(doc,MX,y+MH*i,META_W,MH,{fill:"#f3f4f6"});
      doc.font("Helvetica").fontSize(7.5).fillColor("#6b7280").text(l,MX+5,y+MH*i+MH/2-4.5,{width:34,lineBreak:false});
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#111827").text(v,MX+41,y+MH*i+MH/2-4.5,{width:META_W-46,lineBreak:false});
    });
    y += HDR_H;

    // ── BOX 1: DATOS GENERALES ────────────────────────────────────────────────
    const LBL_W = 108, VAL_W = 232, RIGHT_X = ML+LBL_W+VAL_W, RIGHT_W = CW-LBL_W-VAL_W;
    const ROW = 22;

    // helper checkbox
    function drawCb(cx, cy, checked, label) {
      const by = cy+(ROW-8)/2;
      doc.save().rect(cx,by,8,8).lineWidth(0.5).stroke("#374151").restore();
      if (checked) doc.save().font("Helvetica-Bold").fontSize(7).fillColor("#1d4ed8").text("X",cx+1.5,by+0.3,{lineBreak:false}).restore();
      doc.save().font("Helvetica").fontSize(7.5).fillColor("#374151").text(label,cx+11,by+0.5,{lineBreak:false}).restore();
    }

    // Fila 1: UNIDAD DE NEGOCIO + FECHA header
    pdfCell(doc,ML,y,LBL_W,ROW,{fill:"#f3f4f6",text:"UNIDAD DE NEGOCIO",bold:true,size:7.5});
    pdfCell(doc,ML+LBL_W,y,VAL_W,ROW,{text:(order.UnidadNegocio||'').toUpperCase(),size:8.5,bold:true});
    pdfCell(doc,RIGHT_X,y,RIGHT_W,ROW,{fill:"#f3f4f6",text:"FECHA",bold:true,size:8,align:"center"});
    y += ROW;

    // Fila 2: TERMINAL + DÍA|MES|AÑO headers
    pdfCell(doc,ML,y,LBL_W,ROW,{fill:"#f3f4f6",text:"TERMINAL",bold:true,size:7.5});
    pdfCell(doc,ML+LBL_W,y,VAL_W,ROW,{text:(sf.Terminal||'').toUpperCase(),size:8.5,bold:true});
    const DW = RIGHT_W/3;
    ["DÍA","MES","AÑO"].forEach((h,i)=>pdfCell(doc,RIGHT_X+DW*i,y,DW,ROW,{fill:"#e0e7ff",text:h,size:7.5,bold:true,align:"center"}));
    y += ROW;

    // Fila 3: FORMA DE PAGO label + valores fecha
    pdfCell(doc,ML,y,LBL_W+VAL_W,ROW,{fill:"#fafafa",text:"FORMA DE PAGO:",bold:true,size:8});
    [dia,mes,anio].forEach((v,i)=>pdfCell(doc,RIGHT_X+DW*i,y,DW,ROW,{text:v,size:10,bold:true,align:"center"}));
    y += ROW;

    // Fila 4: checkboxes CHEQUE/TRANSFERENCIA + "SOLICITUD DEL PAGO" rect compartido
    pdfCell(doc,ML,y,LBL_W+VAL_W,ROW*2,{fill:"#fafafa"});
    pdfCell(doc,RIGHT_X,y,RIGHT_W,ROW*2,{fill:"#fffbeb"});
    drawCb(ML+8,y,formaPago==='CHEQUE','CHEQUE');
    drawCb(ML+80,y,formaPago==='TRANSFERENCIA','TRANSFERENCIA');
    doc.font("Helvetica").fontSize(7.5).fillColor("#78350f").text("SOLICITUD DEL PAGO PARA EL DÍA:",RIGHT_X+4,y+ROW/2-4,{width:RIGHT_W-8,align:"center",lineBreak:false});
    y += ROW;

    // Fila 5: checkboxes moneda + fecha en letras
    drawCb(ML+8,y,moneda==='MN','M.N.');
    drawCb(ML+58,y,moneda==='DOLARES','DÓLARES');
    drawCb(ML+120,y,moneda==='OTRO','OTRO +');
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#b45309")
      .text(fechaLarga,RIGHT_X+4,y+ROW/2-5,{width:RIGHT_W-8,align:"center",lineBreak:false});
    y += ROW;

    // ── BOX 2: IMPORTE ────────────────────────────────────────────────────────
    y += 8;
    const IR = 22;
    pdfCell(doc,ML,y,LBL_W,IR,{fill:"#f3f4f6",text:"IMPORTE:",bold:true,size:8});
    pdfCell(doc,ML+LBL_W,y,CW-LBL_W,IR,{});
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#1d4ed8").text(fmtMXN(sf.Monto),ML+LBL_W+8,y+4,{width:CW-LBL_W-12,lineBreak:false});
    y += IR;

    const letras = numToLetras(sf.Monto);
    const LH = Math.max(IR, 14 + Math.ceil(letras.length/85)*10);
    pdfCell(doc,ML,y,LBL_W,LH,{fill:"#f3f4f6",text:"CANTIDAD (LETRA):",bold:true,size:7.5});
    pdfCell(doc,ML+LBL_W,y,CW-LBL_W,LH,{});
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#374151").text(letras,ML+LBL_W+6,y+5,{width:CW-LBL_W-10,lineBreak:true});
    y += LH;

    pdfCell(doc,ML,y,LBL_W,IR,{fill:"#f3f4f6",text:"BENEFICIARIO:",bold:true,size:8});
    pdfCell(doc,ML+LBL_W,y,CW-LBL_W,IR,{});
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#111827").text((order.Proveedor||'').toUpperCase(),ML+LBL_W+8,y+5,{width:CW-LBL_W-12,lineBreak:false});
    y += IR;

    const DH = 28;
    pdfCell(doc,ML,y,LBL_W,DH,{fill:"#f3f4f6",text:"DESCRIPCIÓN:",bold:true,size:8});
    pdfCell(doc,ML+LBL_W,y,CW-LBL_W,DH,{});
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#1d4ed8").text((sf.Concepto||'').toUpperCase(),ML+LBL_W+6,y+7,{width:CW-LBL_W-12,align:"center",lineBreak:false});
    y += DH;

    // ── CHEQUE instrucción ────────────────────────────────────────────────────
    y += 6;
    pdfCell(doc,ML,y,70,ROW,{fill:"#f3f4f6",text:"CHEQUE",bold:true,size:8,align:"center"});
    pdfCell(doc,ML+70,y,CW-70,ROW,{fill:"#fafafa"});
    drawCb(ML+90,y,formaPago==='CHEQUE'&&entregarA==='BENEFICIARIO','ENTREGAR AL BENEFICIARIO');
    drawCb(ML+245,y,formaPago==='CHEQUE'&&entregarA==='SOLICITANTE','ENTREGAR AL SOLICITANTE');
    y += ROW;

    // ── BOX 3: TRANSFERENCIA ──────────────────────────────────────────────────
    y += 6;
    pdfCell(doc,ML,y,CW,20,{fill:"#dbeafe"});
    doc.font("Helvetica-Bold").fontSize(8).fillColor("#1e40af").text("PARA USO EXCLUSIVO EN TRANSFERENCIA",ML+8,y+5,{width:270,lineBreak:false});
    doc.font("Helvetica").fontSize(7).fillColor("#374151").text("(Agregar copia del estado de cuenta cuando es por primera vez)",ML+282,y+6,{lineBreak:false});
    y += 20;

    const trfRows = [
      [["NOMBRE DEL BANCO",sf.NombreBanco,1.4],["CIUDAD",sf.Ciudad,0.8],["ESTADO",sf.EstadoBanco,0.8],["PAÍS",sf.Pais,0.8]],
      [["N° DE SUCURSAL",sf.NumSucursal,0.8],["NOMBRE DE LA SUCURSAL",sf.NombreSucursal,1.2],["SWIFT",sf.Swift,0.8]],
      [["N° DE CUENTA",sf.NumCuenta,0.9],["CLABE INTERBANCARIA",sf.ClaveInterbancaria,1.4],["ABA",sf.AEA||'',0.55]],
    ];
    const TR_H = 22;
    trfRows.forEach(row => {
      const total = row.reduce((s,[,,p])=>s+p,0);
      let cx = ML;
      row.forEach(([lbl,val,parts])=>{
        const w = Math.floor(CW*parts/total);
        pdfCell(doc,cx,y,w,TR_H,{fill:"#f9fafb"});
        doc.font("Helvetica-Bold").fontSize(7).fillColor("#6b7280").text(lbl,cx+4,y+3,{width:w-8,lineBreak:false});
        doc.font("Helvetica").fontSize(8).fillColor("#111827").text(String(val||''),cx+4,y+12,{width:w-8,lineBreak:false});
        doc.save().moveTo(cx+4,y+TR_H-3).lineTo(cx+w-4,y+TR_H-3).lineWidth(0.4).stroke("#d1d5db").restore();
        cx += w;
      });
      y += TR_H;
    });

    // ── FIRMAS ────────────────────────────────────────────────────────────────
    y += 14;
    const SIG_H = 68, SIG_LBL_W = 28, FW2 = (CW - SIG_LBL_W) / 3;
    pdfCell(doc,ML,y,SIG_LBL_W,SIG_H,{fill:"#f3f4f6"});
    doc.save().translate(ML+SIG_LBL_W/2+4,y+SIG_H-10).rotate(-90)
      .font("Helvetica-Bold").fontSize(7.5).fillColor("#374151")
      .text("F I R M A S",0,-3,{lineBreak:false}).restore();
    [
      {rol:"SOLICITA", nombre:order.Creador||'',   cargo:"Solicitante"},
      {rol:"AUTORIZA", nombre:sf.AprobadoPor1||'', cargo:"Administración"},
      {rol:"AUTORIZA", nombre:sf.AprobadoPor2||'', cargo:"Secretaría Académica"},
    ].forEach((f,i)=>{
      const fx = ML+SIG_LBL_W+FW2*i;
      doc.save().rect(fx,y,FW2,SIG_H).lineWidth(0.4).stroke("#d1d5db").restore();
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#1e3a8a").text(f.rol,fx,y+7,{width:FW2,align:"center",lineBreak:false});
      doc.save().moveTo(fx+10,y+46).lineTo(fx+FW2-10,y+46).lineWidth(0.6).stroke("#374151").restore();
      doc.font("Helvetica").fontSize(8).fillColor("#111827").text(f.nombre||'—',fx,y+49,{width:FW2,align:"center",lineBreak:false});
      doc.font("Helvetica").fontSize(7.5).fillColor("#6b7280").text(f.cargo,fx,y+59,{width:FW2,align:"center",lineBreak:false});
    });

    doc.end();
  } catch (err) {
    console.log("ERROR SF PDF:", err.message);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  }
});

// ─── SOLICITUD DE FONDOS — APROBAR ───────────────────────────────────────────
app.post("/api/ordenescompra/:id/solicitud-fondos/aprobar", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const rol     = req.usuario?.rol;
    const nombre  = req.usuario?.nombre || '';
    const { paso } = req.body;

    // Determinar paso según rol
    let pasoNum = Number(paso) || 0;
    if (rol === 'autorizador1') pasoNum = 1;
    if (rol === 'autorizador2') pasoNum = 2;
    if (!pasoNum || ![1,2].includes(pasoNum))
      return res.status(400).json({ error: "Paso inválido (debe ser 1 o 2)" });

    const sfRes = await pool.request().input("id", sql.Int, orderId)
      .query("SELECT * FROM dbo.SolicitudesFondos WHERE OrdenCompraId=@id");
    const sf = sfRes.recordset[0];
    if (!sf) return res.status(404).json({ error: "Solicitud de fondos no encontrada" });

    if (pasoNum === 1) {
      if (sf.Aprobado1) return res.status(400).json({ error: "Ya fue aprobada en el paso 1" });
      await pool.request()
        .input("id", sql.Int, orderId).input("por", sql.NVarChar(150), nombre)
        .query(`UPDATE dbo.SolicitudesFondos SET Aprobado1=1, AprobadoPor1=@por,
                FechaAprobacion1=SYSUTCDATETIME() WHERE OrdenCompraId=@id`);
    } else {
      if (!sf.Aprobado1) return res.status(400).json({ error: "Primero debe aprobarse el paso 1 (Administración)" });
      if (sf.Aprobado2) return res.status(400).json({ error: "Ya fue aprobada en el paso 2" });
      await pool.request()
        .input("id", sql.Int, orderId).input("por", sql.NVarChar(150), nombre)
        .query(`UPDATE dbo.SolicitudesFondos SET Aprobado2=1, AprobadoPor2=@por,
                FechaAprobacion2=SYSUTCDATETIME(), Estado='aprobada' WHERE OrdenCompraId=@id`);
    }
    res.json({ ok: true });
  } catch (err) {
    console.log("❌ ERROR APROBAR SF:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─── SOLICITUDES DE FONDOS — PENDIENTES (para tab Autorizar) ─────────────────
app.get("/api/solicitudes-fondos/pendientes", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT sf.SolicitudId, sf.OrdenCompraId, sf.Folio, sf.Monto, sf.Estado,
             sf.Aprobado1, sf.AprobadoPor1, sf.FechaAprobacion1,
             sf.Aprobado2, sf.AprobadoPor2, sf.FechaAprobacion2,
             sf.CreadoPor, sf.FechaCreacion,
             oc.Folio AS OrdenFolio, u.Nombre AS UnidadNegocio, p.Nombre AS Proveedor
      FROM dbo.SolicitudesFondos sf
      INNER JOIN dbo.OrdenesCompra oc ON sf.OrdenCompraId = oc.OrdenCompraId
      INNER JOIN dbo.UnidadesNegocio u ON oc.UnidadNegocioId = u.UnidadNegocioId
      INNER JOIN dbo.Proveedores p ON oc.ProveedorId = p.ProveedorId
      WHERE sf.Estado != 'aprobada'
      ORDER BY sf.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── EVALUACIÓN AL PROVEEDOR ──────────────────────────────────────────────────
// Clave: (OrdenCompraId, Tipo) — una evaluación de compras Y una de servicios por orden

app.post("/api/ordenescompra/:id/evaluacion", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const { tipo, criterios, puntajeCalidad, puntajeTiempos, puntajeCantidad, puntajePosventa, observaciones, departamento } = req.body;
    const tipoNorm = (tipo || "compras").toLowerCase();
    const total = (Number(puntajeCalidad)||0) + (Number(puntajeTiempos)||0) + (Number(puntajeCantidad)||0) + (Number(puntajePosventa)||0);

    const existe = await pool.request()
      .input("id", sql.Int, orderId)
      .input("tipo", sql.NVarChar(20), tipoNorm)
      .query("SELECT EvaluacionId FROM dbo.EvaluacionesProveedor WHERE OrdenCompraId=@id AND Tipo=@tipo");

    const inputs = (r) => r
      .input("id",   sql.Int,           orderId)
      .input("tipo", sql.NVarChar(20),  tipoNorm)
      .input("crit", sql.NVarChar(sql.MAX), JSON.stringify(criterios || {}))
      .input("cal",  sql.Decimal(5,2),  Number(puntajeCalidad)||0)
      .input("tiem", sql.Decimal(5,2),  Number(puntajeTiempos)||0)
      .input("cant", sql.Decimal(5,2),  Number(puntajeCantidad)||0)
      .input("pos",  sql.Decimal(5,2),  Number(puntajePosventa)||0)
      .input("tot",  sql.Decimal(5,2),  total)
      .input("obs",  sql.NVarChar(2000), observaciones || null)
      .input("dep",  sql.NVarChar(200),  departamento || null)
      .input("ev",   sql.NVarChar(150),  req.usuario?.nombre || null);

    if (existe.recordset.length > 0) {
      await inputs(pool.request()).query(`
        UPDATE dbo.EvaluacionesProveedor
        SET Criterios=@crit, PuntajeCalidad=@cal, PuntajeTiempos=@tiem,
            PuntajeCantidad=@cant, PuntajePosventa=@pos, PuntajeTotal=@tot,
            Observaciones=@obs, Departamento=@dep, Evaluador=@ev,
            FechaEvaluacion=SYSUTCDATETIME()
        WHERE OrdenCompraId=@id AND Tipo=@tipo`);
    } else {
      await inputs(pool.request()).query(`
        INSERT INTO dbo.EvaluacionesProveedor
          (OrdenCompraId,Tipo,Criterios,PuntajeCalidad,PuntajeTiempos,PuntajeCantidad,PuntajePosventa,PuntajeTotal,Observaciones,Departamento,Evaluador)
        VALUES(@id,@tipo,@crit,@cal,@tiem,@cant,@pos,@tot,@obs,@dep,@ev)`);
    }
    res.json({ total, aprobada: total >= 80 });
  } catch (err) {
    console.log("❌ ERROR EVALUACION:", err);
    res.status(500).json({ error: err.message });
  }
});

// GET ?tipo=compras|servicios  →  devuelve la evaluación de ese tipo o null
app.get("/api/ordenescompra/:id/evaluacion", autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const orderId = Number(req.params.id);
    const tipo = (req.query.tipo || "").toLowerCase();

    const query = tipo
      ? "SELECT * FROM dbo.EvaluacionesProveedor WHERE OrdenCompraId=@id AND Tipo=@tipo"
      : "SELECT * FROM dbo.EvaluacionesProveedor WHERE OrdenCompraId=@id ORDER BY Tipo";

    const r = await pool.request()
      .input("id",   sql.Int,          orderId)
      .input("tipo", sql.NVarChar(20), tipo || "")
      .query(query);

    if (tipo) {
      const row = r.recordset[0];
      if (!row) return res.json(null);
      try { row.Criterios = JSON.parse(row.Criterios || "{}"); } catch { row.Criterios = {}; }
      return res.json(row);
    }

    // Sin filtro: devuelve objeto { compras: {...}|null, servicios: {...}|null }
    const result = { compras: null, servicios: null };
    for (const row of r.recordset) {
      try { row.Criterios = JSON.parse(row.Criterios || "{}"); } catch { row.Criterios = {}; }
      result[row.Tipo] = row;
    }
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── ÓRDENES DE MANTENIMIENTO ─────────────────────────────────────────────────
app.get('/api/ordenes-mantenimiento', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT om.*, oc.Folio AS FolioOC
      FROM OrdenesMantenimiento om
      LEFT JOIN OrdenesCompra oc ON om.OrdenCompraId = oc.OrdenCompraId
      WHERE om.Activo = 1
      ORDER BY om.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/ordenes-mantenimiento/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const omRes = await pool.request().input('id', sql.Int, id).query(`
      SELECT om.*, oc.Folio AS FolioOC
      FROM OrdenesMantenimiento om
      LEFT JOIN OrdenesCompra oc ON om.OrdenCompraId = oc.OrdenCompraId
      WHERE om.OrdenMantenimientoId = @id AND om.Activo = 1
    `);
    if (!omRes.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const mat = await pool.request().input('id', sql.Int, id).query(`
      SELECT * FROM OrdenesMantenimientoMateriales WHERE OrdenMantenimientoId = @id
    `);
    res.json({ orden: omRes.recordset[0], materiales: mat.recordset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/ordenes-mantenimiento', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const r = await pool.request()
      .input('Departamento',     sql.NVarChar(200),  d.departamento     || null)
      .input('FechaReporte',     sql.Date,            d.fechaReporte     || null)
      .input('NombreSolicita',   sql.NVarChar(300),   d.nombreSolicita   || null)
      .input('Puesto',           sql.NVarChar(200),   d.puesto           || null)
      .input('Equipo',           sql.NVarChar(200),   d.equipo           || null)
      .input('Codigo',           sql.NVarChar(100),   d.codigo           || null)
      .input('RazonOrden',       sql.NVarChar(100),   d.razonOrden       || null)
      .input('DescripcionFalla', sql.NVarChar(sql.MAX), d.descripcionFalla || null)
      .input('CreadoPor',        sql.NVarChar(150),   d.creadoPor        || null)
      .query(`
        INSERT INTO OrdenesMantenimiento
          (Departamento,FechaReporte,NombreSolicita,Puesto,Equipo,Codigo,RazonOrden,DescripcionFalla,CreadoPor,Estado)
        VALUES
          (@Departamento,@FechaReporte,@NombreSolicita,@Puesto,@Equipo,@Codigo,@RazonOrden,@DescripcionFalla,@CreadoPor,'Pendiente');
        SELECT SCOPE_IDENTITY() AS id;
      `);
    const newId = r.recordset[0].id;
    const year  = new Date().getFullYear();
    const folio = `OM-${year}-${String(newId).padStart(6, '0')}`;
    await pool.request().input('folio', sql.NVarChar(50), folio).input('id', sql.Int, newId)
      .query('UPDATE OrdenesMantenimiento SET Folio=@folio WHERE OrdenMantenimientoId=@id');
    res.json({ id: newId, folio });
    // Notificar a personal de mantenimiento (fire-and-forget)
    getEmailsPorRoles(['mantenimiento', 'jefe_mantenimiento']).then(emails => {
      if (emails.length)
        sendMail(emails, `Nueva Orden de Mantenimiento — ${folio}`,
          emailOMCreada(folio, d.equipo, d.departamento, d.razonOrden, d.nombreSolicita));
    }).catch(() => {});
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/ordenes-mantenimiento/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const d = req.body;
    await pool.request()
      .input('id',                      sql.Int,              id)
      .input('TipoFalla',               sql.NVarChar(100),    d.tipoFalla               || null)
      .input('FechaTerminacion',        sql.Date,             d.fechaTerminacion        || null)
      .input('DescripcionMantenimiento',sql.NVarChar(sql.MAX),d.descripcionMantenimiento|| null)
      .input('TecnicoResponsable',      sql.NVarChar(300),    d.tecnicoResponsable      || null)
      .input('UsuarioEquipo',           sql.NVarChar(300),    d.usuarioEquipo           || null)
      .input('Estado',                  sql.NVarChar(50),     d.estado                  || 'En proceso')
      .query(`
        UPDATE OrdenesMantenimiento SET
          TipoFalla=@TipoFalla, FechaTerminacion=@FechaTerminacion,
          DescripcionMantenimiento=@DescripcionMantenimiento,
          TecnicoResponsable=@TecnicoResponsable, UsuarioEquipo=@UsuarioEquipo,
          Estado=@Estado
        WHERE OrdenMantenimientoId=@id
      `);
    // Replace materiales
    await pool.request().input('id', sql.Int, id)
      .query('DELETE FROM OrdenesMantenimientoMateriales WHERE OrdenMantenimientoId=@id');
    const materiales = d.materiales || [];
    for (const m of materiales) {
      if (!m.material?.trim()) continue;
      await pool.request()
        .input('oid', sql.Int, id)
        .input('mat', sql.NVarChar(500), m.material)
        .input('qty', sql.NVarChar(100), m.cantidad || '')
        .input('pid', sql.Int, m.productoId ? Number(m.productoId) : null)
        .query('INSERT INTO OrdenesMantenimientoMateriales (OrdenMantenimientoId,Material,Cantidad,ProductoId) VALUES(@oid,@mat,@qty,@pid)');

      // Descontar del inventario si se marca como Completada
      if (m.productoId && d.estado === 'Completada') {
        const cantConsumo = parseFloat(m.cantidad) || 0;
        if (cantConsumo > 0) {
          const prodRes = await pool.request()
            .input('pid', sql.Int, Number(m.productoId))
            .query('SELECT CantidadReal FROM Inventario WHERE ProductoId=@pid');
          if (prodRes.recordset.length) {
            const cantAnterior = Number(prodRes.recordset[0].CantidadReal);
            const cantNueva    = Math.max(0, cantAnterior - cantConsumo);
            await pool.request()
              .input('pid',  sql.Int,           Number(m.productoId))
              .input('cant', sql.Decimal(10,2),  cantNueva)
              .query('UPDATE Inventario SET CantidadReal=@cant WHERE ProductoId=@pid');
            await pool.request()
              .input('pid',  sql.Int,           Number(m.productoId))
              .input('cant', sql.Decimal(10,2),  cantConsumo)
              .input('ant',  sql.Decimal(10,2),  cantAnterior)
              .input('oid',  sql.Int,            id)
              .input('usr',  sql.NVarChar(150),  req.usuario?.nombre || '')
              .query(`INSERT INTO InventarioMovimientos
                        (ProductoId,TipoMovimiento,Cantidad,CantidadAnterior,OrdenMantenimientoId,Usuario)
                      VALUES(@pid,'consumo',@cant,@ant,@oid,@usr)`);
          }
        }
      }
    }
    res.json({ ok: true });
    // Notificar al jefe de mantenimiento si la orden se completó (fire-and-forget)
    if (d.estado === 'Completada') {
      (async () => {
        try {
          const omRes = await pool.request().input('id', sql.Int, id)
            .query('SELECT Folio, Equipo FROM OrdenesMantenimiento WHERE OrdenMantenimientoId=@id');
          if (!omRes.recordset.length) return;
          const om = omRes.recordset[0];
          const emails = await getEmailsPorRoles(['jefe_mantenimiento']);
          if (emails.length)
            sendMail(emails, `Orden ${om.Folio} completada`,
              emailOMCompletada(om.Folio, om.Equipo, d.tecnicoResponsable, d.tipoFalla,
                d.descripcionMantenimiento, (d.materiales || []).filter(m => m.material?.trim())));
        } catch(e) { console.log('Email OM completada:', e.message); }
      })();
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/ordenes-mantenimiento/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin', 'jefe_mantenimiento'].includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permiso' });
    const id = Number(req.params.id);
    const d = req.body;
    await pool.request()
      .input('id',                sql.Int,              id)
      .input('Departamento',      sql.NVarChar(200),    d.Departamento      ?? null)
      .input('FechaReporte',      sql.Date,             d.FechaReporte      ?? null)
      .input('NombreSolicita',    sql.NVarChar(300),    d.NombreSolicita    ?? null)
      .input('Puesto',            sql.NVarChar(200),    d.Puesto            ?? null)
      .input('Equipo',            sql.NVarChar(200),    d.Equipo            ?? null)
      .input('Codigo',            sql.NVarChar(100),    d.Codigo            ?? null)
      .input('RazonOrden',        sql.NVarChar(100),    d.RazonOrden        ?? null)
      .input('DescripcionFalla',  sql.NVarChar(sql.MAX),d.DescripcionFalla  ?? null)
      .input('Estado',            sql.NVarChar(50),     d.Estado            ?? null)
      .input('TecnicoResponsable',sql.NVarChar(300),    d.TecnicoResponsable ?? null)
      .query(`
        UPDATE OrdenesMantenimiento SET
          Departamento=@Departamento, FechaReporte=@FechaReporte,
          NombreSolicita=@NombreSolicita, Puesto=@Puesto,
          Equipo=@Equipo, Codigo=@Codigo, RazonOrden=@RazonOrden,
          DescripcionFalla=@DescripcionFalla, Estado=@Estado,
          TecnicoResponsable=@TecnicoResponsable
        WHERE OrdenMantenimientoId=@id
      `);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/ordenes-mantenimiento/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin')
      return res.status(403).json({ error: 'Solo admins pueden eliminar órdenes' });
    const id = Number(req.params.id);
    await pool.request().input('id', sql.Int, id)
      .query('UPDATE OrdenesMantenimiento SET Activo=0 WHERE OrdenMantenimientoId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Inventario ────────────────────────────────────────────────────────────────
app.get('/api/inventario', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT i.*,
        CASE WHEN i.CantidadReal <= 0          THEN 'agotado'
             WHEN i.CantidadReal < i.CantidadMinima THEN 'bajo'
             ELSE 'ok' END AS EstadoStock
      FROM Inventario i
      ORDER BY i.NombreProducto
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/inventario/dashboard', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const stats = await pool.request().query(`
      SELECT
        COUNT(*)                                                               AS TotalProductos,
        SUM(CASE WHEN Activo=1 THEN 1 ELSE 0 END)                            AS ProductosActivos,
        SUM(CASE WHEN CantidadReal<=0 AND Activo=1 THEN 1 ELSE 0 END)        AS Agotados,
        SUM(CASE WHEN CantidadReal>0 AND CantidadReal<CantidadMinima AND Activo=1 THEN 1 ELSE 0 END) AS StockBajo,
        SUM(CantidadReal * ISNULL(Precio,0))                                 AS ValorTotal
      FROM Inventario
    `);
    const movs = await pool.request().query(`
      SELECT TOP 15 m.*, i.NombreProducto, i.UnidadMedida
      FROM InventarioMovimientos m
      JOIN Inventario i ON i.ProductoId = m.ProductoId
      ORDER BY m.Fecha DESC
    `);
    res.json({ stats: stats.recordset[0], movimientos: movs.recordset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/inventario', autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const r = await pool.request()
      .input('NombreProducto', sql.NVarChar(300),  d.nombreProducto || d.NombreProducto)
      .input('Descripcion',    sql.NVarChar(500),   d.descripcion    || d.Descripcion    || null)
      .input('UnidadMedida',   sql.NVarChar(100),   d.unidadMedida   || d.UnidadMedida   || 'pza')
      .input('CantidadMinima', sql.Decimal(10,2),   Number(d.cantidadMinima ?? d.CantidadMinima ?? 0))
      .input('CantidadReal',   sql.Decimal(10,2),   Number(d.cantidadReal   ?? d.CantidadReal   ?? 0))
      .input('Precio',         sql.Decimal(18,2),   Number(d.precio         ?? d.Precio         ?? 0))
      .query(`
        INSERT INTO Inventario (NombreProducto,Descripcion,UnidadMedida,CantidadMinima,CantidadReal,Precio)
        VALUES (@NombreProducto,@Descripcion,@UnidadMedida,@CantidadMinima,@CantidadReal,@Precio);
        SELECT SCOPE_IDENTITY() AS id;
      `);
    const newId   = r.recordset[0].id;
    const cantIni = Number(d.cantidadReal ?? d.CantidadReal ?? 0);
    if (cantIni > 0) {
      await pool.request()
        .input('pid',  sql.Int,           newId)
        .input('cant', sql.Decimal(10,2),  cantIni)
        .input('usr',  sql.NVarChar(150),  req.usuario?.nombre || '')
        .query(`INSERT INTO InventarioMovimientos (ProductoId,TipoMovimiento,Cantidad,CantidadAnterior,Usuario,Referencia)
                VALUES(@pid,'ingreso',@cant,0,@usr,'Stock inicial')`);
    }
    res.json({ id: newId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/inventario/:id', autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const d  = req.body;
    await pool.request()
      .input('id',             sql.Int,           id)
      .input('NombreProducto', sql.NVarChar(300),  d.nombreProducto || d.NombreProducto)
      .input('Descripcion',    sql.NVarChar(500),   d.descripcion    || d.Descripcion    || null)
      .input('UnidadMedida',   sql.NVarChar(100),   d.unidadMedida   || d.UnidadMedida   || 'pza')
      .input('CantidadMinima', sql.Decimal(10,2),   Number(d.cantidadMinima ?? d.CantidadMinima ?? 0))
      .input('Precio',         sql.Decimal(18,2),   Number(d.precio         ?? d.Precio         ?? 0))
      .input('Activo',         sql.Bit,             d.activo !== undefined ? (d.activo ? 1 : 0) : 1)
      .query(`UPDATE Inventario SET
                NombreProducto=@NombreProducto, Descripcion=@Descripcion,
                UnidadMedida=@UnidadMedida, CantidadMinima=@CantidadMinima,
                Precio=@Precio, Activo=@Activo
              WHERE ProductoId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/inventario/:id/ajuste', autenticar, soloAdmin, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id  = Number(req.params.id);
    const { cantidad, tipo, referencia } = req.body;
    const cur = await pool.request().input('id', sql.Int, id)
      .query('SELECT CantidadReal FROM Inventario WHERE ProductoId=@id');
    if (!cur.recordset.length) return res.status(404).json({ error: 'Producto no encontrado' });
    const cantAnterior = Number(cur.recordset[0].CantidadReal);
    const cantNueva    = tipo === 'ingreso' ? cantAnterior + Number(cantidad) : Number(cantidad);
    await pool.request()
      .input('id',   sql.Int,           id)
      .input('cant', sql.Decimal(10,2),  Math.max(0, cantNueva))
      .query('UPDATE Inventario SET CantidadReal=@cant WHERE ProductoId=@id');
    await pool.request()
      .input('pid',  sql.Int,           id)
      .input('tipo', sql.NVarChar(50),   tipo || 'ajuste')
      .input('cant', sql.Decimal(10,2),  Number(cantidad))
      .input('ant',  sql.Decimal(10,2),  cantAnterior)
      .input('usr',  sql.NVarChar(150),  req.usuario?.nombre || '')
      .input('ref',  sql.NVarChar(300),  referencia || null)
      .query(`INSERT INTO InventarioMovimientos (ProductoId,TipoMovimiento,Cantidad,CantidadAnterior,Usuario,Referencia)
              VALUES(@pid,@tipo,@cant,@ant,@usr,@ref)`);
    res.json({ ok: true, cantidadReal: Math.max(0, cantNueva) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── MÓDULO DE SEGURIDAD ─────────────────────────────────────────────────────

function generateSegFolio(prefix, id) {
  const year = new Date().getFullYear();
  return `${prefix}-${year}-${String(id).padStart(6, '0')}`;
}

// ── Catálogo: Vehículos ───────────────────────────────────────────────────────

app.get('/api/seguridad/vehiculos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT * FROM Vehiculos WHERE Activo=1 ORDER BY Marca, Modelo');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/vehiculos', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const r = await pool.request()
      .input('Marca',     sql.NVarChar(100), d.Marca   || '')
      .input('Modelo',    sql.NVarChar(100), d.Modelo  || '')
      .input('Placa',     sql.NVarChar(20),  d.Placa   || '')
      .input('Año',       sql.Int,           d.Año     ? Number(d.Año)      : null)
      .input('Color',     sql.NVarChar(50),  d.Color   || null)
      .input('Capacidad', sql.Int,           d.Capacidad ? Number(d.Capacidad) : null)
      .query('INSERT INTO Vehiculos (Marca,Modelo,Placa,Año,Color,Capacidad) VALUES (@Marca,@Modelo,@Placa,@Año,@Color,@Capacidad); SELECT SCOPE_IDENTITY() AS id');
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/vehiculos/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    await pool.request()
      .input('id',        sql.Int,           Number(req.params.id))
      .input('Marca',     sql.NVarChar(100), d.Marca   || '')
      .input('Modelo',    sql.NVarChar(100), d.Modelo  || '')
      .input('Placa',     sql.NVarChar(20),  d.Placa   || '')
      .input('Año',       sql.Int,           d.Año     ? Number(d.Año)      : null)
      .input('Color',     sql.NVarChar(50),  d.Color   || null)
      .input('Capacidad', sql.Int,           d.Capacidad ? Number(d.Capacidad) : null)
      .input('Activo',    sql.Bit,           d.Activo !== false ? 1 : 0)
      .query('UPDATE Vehiculos SET Marca=@Marca,Modelo=@Modelo,Placa=@Placa,Año=@Año,Color=@Color,Capacidad=@Capacidad,Activo=@Activo WHERE VehiculoId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Catálogo: Semirremolques ──────────────────────────────────────────────────

app.get('/api/seguridad/semirremolques', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT * FROM Semirremolques WHERE Activo=1 ORDER BY Nombre');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/semirremolques', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const r = await pool.request()
      .input('Nombre',  sql.NVarChar(100), d.Nombre  || '')
      .input('Empresa', sql.NVarChar(100), d.Empresa || null)
      .input('Marca',   sql.NVarChar(100), d.Marca   || null)
      .input('Año',     sql.Int,           d.Año     ? Number(d.Año) : null)
      .query('INSERT INTO Semirremolques (Nombre,Empresa,Marca,Año) VALUES (@Nombre,@Empresa,@Marca,@Año); SELECT SCOPE_IDENTITY() AS id');
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/semirremolques/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    await pool.request()
      .input('id',      sql.Int,           Number(req.params.id))
      .input('Nombre',  sql.NVarChar(100), d.Nombre  || '')
      .input('Empresa', sql.NVarChar(100), d.Empresa || null)
      .input('Marca',   sql.NVarChar(100), d.Marca   || null)
      .input('Año',     sql.Int,           d.Año     ? Number(d.Año) : null)
      .input('Activo',  sql.Bit,           d.Activo !== false ? 1 : 0)
      .query('UPDATE Semirremolques SET Nombre=@Nombre,Empresa=@Empresa,Marca=@Marca,Año=@Año,Activo=@Activo WHERE SemirremolqueId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Catálogo: Extintores ──────────────────────────────────────────────────────

app.get('/api/seguridad/extintores', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT e.*,
        (SELECT TOP 1 FechaRevision FROM RevisionesExtintores WHERE ExtintorId=e.ExtintorId ORDER BY FechaRevision DESC) AS UltimaRevision,
        (SELECT TOP 1 CondicionFisica FROM RevisionesExtintores WHERE ExtintorId=e.ExtintorId ORDER BY FechaRevision DESC) AS UltimaCondicion
      FROM Extintores e WHERE e.Activo=1 ORDER BY e.Codigo
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/extintores', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    const r = await pool.request()
      .input('Codigo',           sql.NVarChar(50),  d.Codigo || '')
      .input('Tipo',             sql.NVarChar(50),  d.Tipo   || null)
      .input('Ubicacion',        sql.NVarChar(300), d.Ubicacion || null)
      .input('FechaVencimiento', sql.Date,          d.FechaVencimiento || null)
      .query('INSERT INTO Extintores (Codigo,Tipo,Ubicacion,FechaVencimiento) VALUES (@Codigo,@Tipo,@Ubicacion,@FechaVencimiento); SELECT SCOPE_IDENTITY() AS id');
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/extintores/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    await pool.request()
      .input('id',               sql.Int,           Number(req.params.id))
      .input('Codigo',           sql.NVarChar(50),  d.Codigo || '')
      .input('Tipo',             sql.NVarChar(50),  d.Tipo   || null)
      .input('Ubicacion',        sql.NVarChar(300), d.Ubicacion || null)
      .input('FechaVencimiento', sql.Date,          d.FechaVencimiento || null)
      .input('Activo',           sql.Bit,           d.Activo !== false ? 1 : 0)
      .query('UPDATE Extintores SET Codigo=@Codigo,Tipo=@Tipo,Ubicacion=@Ubicacion,FechaVencimiento=@FechaVencimiento,Activo=@Activo WHERE ExtintorId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Catálogo: Puntos y Áreas de Revisión ─────────────────────────────────────

app.get('/api/seguridad/puntos-revision', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const puntos = await pool.request().query('SELECT * FROM PuntosRevision WHERE Activo=1 ORDER BY Nombre');
    const areas  = await pool.request().query('SELECT * FROM AreasRevision WHERE Activo=1 ORDER BY Nombre');
    const data = puntos.recordset.map(p => ({
      ...p,
      areas: areas.recordset.filter(a => a.PuntoRevisionId === p.PuntoRevisionId),
    }));
    res.json(data);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/puntos-revision', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion } = req.body;
    const r = await pool.request()
      .input('Nombre',      sql.NVarChar(200), Nombre || '')
      .input('Descripcion', sql.NVarChar(500), Descripcion || null)
      .query('INSERT INTO PuntosRevision (Nombre,Descripcion) VALUES (@Nombre,@Descripcion); SELECT SCOPE_IDENTITY() AS id');
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/puntos-revision/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, Activo } = req.body;
    await pool.request()
      .input('id',          sql.Int,           Number(req.params.id))
      .input('Nombre',      sql.NVarChar(200), Nombre || '')
      .input('Descripcion', sql.NVarChar(500), Descripcion || null)
      .input('Activo',      sql.Bit,           Activo !== false ? 1 : 0)
      .query('UPDATE PuntosRevision SET Nombre=@Nombre,Descripcion=@Descripcion,Activo=@Activo WHERE PuntoRevisionId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/puntos-revision/:id/areas', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre } = req.body;
    const r = await pool.request()
      .input('PuntoRevisionId', sql.Int,           Number(req.params.id))
      .input('Nombre',          sql.NVarChar(200), Nombre || '')
      .query('INSERT INTO AreasRevision (PuntoRevisionId,Nombre) VALUES (@PuntoRevisionId,@Nombre); SELECT SCOPE_IDENTITY() AS id');
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/areas/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Activo } = req.body;
    await pool.request()
      .input('id',     sql.Int,           Number(req.params.id))
      .input('Nombre', sql.NVarChar(200), Nombre || '')
      .input('Activo', sql.Bit,           Activo !== false ? 1 : 0)
      .query('UPDATE AreasRevision SET Nombre=@Nombre,Activo=@Activo WHERE AreaRevisionId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Rondines ──────────────────────────────────────────────────────────────────

app.get('/api/seguridad/rondines', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT r.*,
        (SELECT COUNT(*) FROM RondinesRegistros WHERE RondinId=r.RondinId) AS TotalAreas,
        (SELECT COUNT(*) FROM RondinesRegistros WHERE RondinId=r.RondinId AND Revisado=1) AS AreasRevisadas,
        (SELECT COUNT(*) FROM RondinesRegistros WHERE RondinId=r.RondinId AND TieneIncidencia=1) AS TotalIncidencias
      FROM Rondines r ORDER BY r.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/rondines', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const guardia = req.usuario?.nombre || '';
    const r = await pool.request()
      .input('Guardia',     sql.NVarChar(200), guardia)
      .input('FechaInicio', sql.DateTime2,     new Date())
      .query(`INSERT INTO Rondines (Guardia,FechaInicio,Estado) VALUES (@Guardia,@FechaInicio,'en_curso'); SELECT SCOPE_IDENTITY() AS id`);
    const rondinId = r.recordset[0].id;
    const folio    = generateSegFolio('RND', rondinId);
    await pool.request()
      .input('id',    sql.Int,          rondinId)
      .input('Folio', sql.NVarChar(50), folio)
      .query('UPDATE Rondines SET Folio=@Folio WHERE RondinId=@id');

    const puntos = await pool.request().query(`
      SELECT ar.AreaRevisionId, ar.PuntoRevisionId
      FROM AreasRevision ar
      JOIN PuntosRevision pr ON ar.PuntoRevisionId=pr.PuntoRevisionId
      WHERE ar.Activo=1 AND pr.Activo=1
    `);
    for (const p of puntos.recordset) {
      await pool.request()
        .input('RondinId',        sql.Int, rondinId)
        .input('PuntoRevisionId', sql.Int, p.PuntoRevisionId)
        .input('AreaRevisionId',  sql.Int, p.AreaRevisionId)
        .query('INSERT INTO RondinesRegistros (RondinId,PuntoRevisionId,AreaRevisionId,Revisado) VALUES (@RondinId,@PuntoRevisionId,@AreaRevisionId,0)');
    }
    res.json({ ok: true, rondinId, folio });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/seguridad/rondines/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const r  = await pool.request().input('id', sql.Int, id).query('SELECT * FROM Rondines WHERE RondinId=@id');
    if (!r.recordset.length) return res.status(404).json({ error: 'Rondín no encontrado' });
    const registros = await pool.request().input('id', sql.Int, id).query(`
      SELECT rr.*, pr.Nombre AS PuntoNombre, ar.Nombre AS AreaNombre
      FROM RondinesRegistros rr
      LEFT JOIN PuntosRevision pr ON rr.PuntoRevisionId=pr.PuntoRevisionId
      LEFT JOIN AreasRevision  ar ON rr.AreaRevisionId=ar.AreaRevisionId
      WHERE rr.RondinId=@id
      ORDER BY pr.Nombre, ar.Nombre
    `);
    res.json({ ...r.recordset[0], registros: registros.recordset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/rondines/:id/registro/:registroId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const rondinId   = Number(req.params.id);
    const registroId = Number(req.params.registroId);
    const { TieneIncidencia, NivelSeveridad, DescripcionIncidencia, RequiereMantenimiento, FotoUrl } = req.body;
    await pool.request()
      .input('id',                    sql.Int,            registroId)
      .input('HoraRevision',          sql.DateTime2,      new Date())
      .input('TieneIncidencia',       sql.Bit,            TieneIncidencia       ? 1 : 0)
      .input('NivelSeveridad',        sql.NVarChar(20),   NivelSeveridad        || null)
      .input('DescripcionIncidencia', sql.NVarChar(4000), DescripcionIncidencia || null)
      .input('RequiereMantenimiento', sql.Bit,            RequiereMantenimiento ? 1 : 0)
      .input('FotoUrl',               sql.NVarChar(500),  FotoUrl               || null)
      .query(`UPDATE RondinesRegistros SET
        Revisado=1, HoraRevision=@HoraRevision,
        TieneIncidencia=@TieneIncidencia, NivelSeveridad=@NivelSeveridad,
        DescripcionIncidencia=@DescripcionIncidencia, RequiereMantenimiento=@RequiereMantenimiento,
        FotoUrl=@FotoUrl
        WHERE RegistroId=@id`);

    // Si requiere mantenimiento, crear OM automáticamente
    let omFolio = null;
    if (RequiereMantenimiento) {
      try {
        const reg = await pool.request().input('id', sql.Int, registroId).query(`
          SELECT rr.*, pr.Nombre AS PuntoNombre, ar.Nombre AS AreaNombre
          FROM RondinesRegistros rr
          LEFT JOIN PuntosRevision pr ON rr.PuntoRevisionId=pr.PuntoRevisionId
          LEFT JOIN AreasRevision  ar ON rr.AreaRevisionId=ar.AreaRevisionId
          WHERE rr.RegistroId=@id
        `);
        const ron = await pool.request().input('id', sql.Int, rondinId)
          .query('SELECT Folio, Guardia FROM Rondines WHERE RondinId=@id');
        if (reg.recordset.length && ron.recordset.length) {
          const registro = reg.recordset[0];
          const rondin   = ron.recordset[0];
          const omR = await pool.request()
            .input('Departamento',     sql.NVarChar(200),    registro.PuntoNombre  || null)
            .input('FechaReporte',     sql.Date,             new Date())
            .input('NombreSolicita',   sql.NVarChar(300),    rondin.Guardia        || null)
            .input('Equipo',           sql.NVarChar(200),    registro.AreaNombre   || null)
            .input('RazonOrden',       sql.NVarChar(100),    'correctivo')
            .input('DescripcionFalla', sql.NVarChar(sql.MAX),
              `Incidencia detectada en rondín ${rondin.Folio}. Área: ${registro.AreaNombre}. ${DescripcionIncidencia || ''}`)
            .input('CreadoPor',        sql.NVarChar(150),    rondin.Guardia        || null)
            .query(`INSERT INTO OrdenesMantenimiento
              (Departamento,FechaReporte,NombreSolicita,Equipo,RazonOrden,DescripcionFalla,CreadoPor,Estado)
              VALUES (@Departamento,@FechaReporte,@NombreSolicita,@Equipo,@RazonOrden,@DescripcionFalla,@CreadoPor,'Pendiente');
              SELECT SCOPE_IDENTITY() AS id;`);
          const omId  = omR.recordset[0].id;
          const year  = new Date().getFullYear();
          omFolio = `OM-${year}-${String(omId).padStart(6, '0')}`;
          await pool.request()
            .input('folio', sql.NVarChar(50), omFolio)
            .input('id',    sql.Int,          omId)
            .query('UPDATE OrdenesMantenimiento SET Folio=@folio WHERE OrdenMantenimientoId=@id');
          await pool.request()
            .input('omId', sql.Int, omId)
            .input('regId', sql.Int, registroId)
            .query('UPDATE RondinesRegistros SET OrdenMantenimientoId=@omId WHERE RegistroId=@regId');
        }
      } catch (e) { console.log('❌ Error creando OM desde rondín:', e.message); }
    }

    res.json({ ok: true, omFolio });

    if (TieneIncidencia) {
      ;(async () => {
        try {
          const ron = await pool.request().input('id', sql.Int, rondinId)
            .query('SELECT Folio, Guardia FROM Rondines WHERE RondinId=@id');
          const reg = await pool.request().input('id', sql.Int, registroId).query(`
            SELECT rr.*, pr.Nombre AS PuntoNombre, ar.Nombre AS AreaNombre
            FROM RondinesRegistros rr
            LEFT JOIN PuntosRevision pr ON rr.PuntoRevisionId=pr.PuntoRevisionId
            LEFT JOIN AreasRevision  ar ON rr.AreaRevisionId=ar.AreaRevisionId
            WHERE rr.RegistroId=@id
          `);
          if (!ron.recordset.length || !reg.recordset.length) return;
          const rondin   = ron.recordset[0];
          const registro = reg.recordset[0];
          const html = emailIncidenciaSeguridad(rondin.Folio, registro.PuntoNombre, registro.AreaNombre,
            NivelSeveridad, DescripcionIncidencia, rondin.Guardia);
          if (NivelSeveridad === 'critica') {
            const admins = await getEmailsPorRoles(['admin']);
            if (admins.length) sendMail(admins, `⚠️ Incidencia CRÍTICA en rondín ${rondin.Folio}`, html);
          }
          if (RequiereMantenimiento) {
            const mant = await getEmailsPorRoles(['mantenimiento', 'jefe_mantenimiento']);
            const asunto = omFolio
              ? `Incidencia en rondín ${rondin.Folio} — OM ${omFolio} generada automáticamente`
              : `Incidencia en rondín ${rondin.Folio} requiere mantenimiento`;
            if (mant.length) sendMail(mant, asunto, html);
          }
        } catch (e) { console.log('Email incidencia rondín:', e.message); }
      })();
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/rondines/:id/finalizar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { Observaciones } = req.body;
    await pool.request()
      .input('id',           sql.Int,           id)
      .input('FechaFin',     sql.DateTime2,     new Date())
      .input('Observaciones',sql.NVarChar(4000),Observaciones || null)
      .query(`UPDATE Rondines SET Estado='finalizado',FechaFin=@FechaFin,Observaciones=@Observaciones WHERE RondinId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Revisiones de Extintores ──────────────────────────────────────────────────

app.get('/api/seguridad/extintores/:id/revisiones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query('SELECT * FROM RevisionesExtintores WHERE ExtintorId=@id ORDER BY FechaRevision DESC');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/revisiones-extintores', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d       = req.body;
    const guardia = req.usuario?.nombre || '';
    const r = await pool.request()
      .input('ExtintorId',         sql.Int,           Number(d.ExtintorId))
      .input('Guardia',            sql.NVarChar(200), d.Guardia || guardia)
      .input('FechaRevision',      sql.Date,          d.FechaRevision || new Date().toISOString().substring(0, 10))
      .input('PresionAdecuada',    sql.Bit,           d.PresionAdecuada    ? 1 : 0)
      .input('CondicionFisica',    sql.NVarChar(100), d.CondicionFisica    || null)
      .input('VencimientoVigente', sql.Bit,           d.VencimientoVigente ? 1 : 0)
      .input('Observaciones',      sql.NVarChar(4000),d.Observaciones      || null)
      .query(`INSERT INTO RevisionesExtintores
        (ExtintorId,Guardia,FechaRevision,PresionAdecuada,CondicionFisica,VencimientoVigente,Observaciones)
        VALUES (@ExtintorId,@Guardia,@FechaRevision,@PresionAdecuada,@CondicionFisica,@VencimientoVigente,@Observaciones);
        SELECT SCOPE_IDENTITY() AS id`);
    res.json({ ok: true, id: r.recordset[0].id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Visitas ───────────────────────────────────────────────────────────────────

app.get('/api/seguridad/visitas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { fecha } = req.query;
    const req2 = pool.request();
    let q = 'SELECT * FROM dbo.VisitasSeguridad';
    if (fecha) { q += ' WHERE CAST(FechaCreacion AS DATE)=@fecha'; req2.input('fecha', sql.Date, fecha); }
    q += ' ORDER BY FechaCreacion DESC';
    const r = await req2.query(q);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/visitas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d       = req.body;
    const guardia = req.usuario?.nombre || '';
    // Detectar columnas en el momento si startup no lo hizo
    if (!visitasCols.size) {
      try {
        const cr = await pool.request().query(`SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.VisitasSeguridad')`);
        if (cr.recordset.length) visitasCols = new Set(cr.recordset.map(r => r.name));
      } catch {}
    }
    const knownCols = visitasCols.size ? visitasCols : new Set(['NombreVisitante','Empresa','Documento','TipoVisita','AQuienVisita','Motivo']);
    const req2    = pool.request();
    const names   = [];
    const vals    = [];
    const add = (col, type, val) => {
      if (knownCols.has(col)) { req2.input(col, type, val); names.push(col); vals.push(`@${col}`); }
    };
    add('NombreVisitante', sql.NVarChar(300), d.NombreVisitante || '');
    add('Empresa',         sql.NVarChar(200), d.Empresa         || null);
    add('Documento',       sql.NVarChar(100), d.Documento       || null);
    add('TipoVisita',      sql.NVarChar(50),  d.TipoVisita      || 'general');
    add('AQuienVisita',    sql.NVarChar(300), d.AQuienVisita    || null);
    add('Motivo',          sql.NVarChar(500), d.Motivo          || null);
    add('HoraEntrada',     sql.DateTime2,     new Date());
    add('Guardia',         sql.NVarChar(200), guardia);
    const r = await req2.query(
      `INSERT INTO dbo.VisitasSeguridad (${names.join(',')}) VALUES (${vals.join(',')});
       SELECT SCOPE_IDENTITY() AS id`
    );
    const visitaId = r.recordset[0].id;
    const folio    = generateSegFolio('VIS', visitaId);
    try {
      await pool.request().input('id', sql.Int, visitaId).input('Folio', sql.NVarChar(50), folio)
        .query(`UPDATE dbo.VisitasSeguridad SET Folio=@Folio WHERE ${visitasPK}=@id`);
    } catch {}
    res.json({ ok: true, visitaId, folio });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/visitas/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { NombreVisitante, Empresa, Documento, AQuienVisita, Motivo, TipoVisita } = req.body;
    await pool.request()
      .input('id',              sql.Int,            id)
      .input('NombreVisitante', sql.NVarChar(300),  NombreVisitante || null)
      .input('Empresa',         sql.NVarChar(200),  Empresa         || null)
      .input('Documento',       sql.NVarChar(100),  Documento       || null)
      .input('AQuienVisita',    sql.NVarChar(200),  AQuienVisita    || null)
      .input('Motivo',          sql.NVarChar(500),  Motivo          || null)
      .input('TipoVisita',      sql.NVarChar(50),   TipoVisita      || 'general')
      .query(`UPDATE dbo.VisitasSeguridad SET
        NombreVisitante=@NombreVisitante, Empresa=@Empresa, Documento=@Documento,
        AQuienVisita=@AQuienVisita, Motivo=@Motivo, TipoVisita=@TipoVisita
        WHERE ${visitasPK}=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/visitas/:id/salida', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Observaciones } = req.body;
    await pool.request()
      .input('id',           sql.Int,           Number(req.params.id))
      .input('HoraSalida',   sql.DateTime2,     new Date())
      .input('Observaciones',sql.NVarChar(4000),Observaciones || null)
      .query(`UPDATE dbo.VisitasSeguridad SET HoraSalida=@HoraSalida,Observaciones=@Observaciones WHERE ${visitasPK}=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Órdenes de Vehículo ───────────────────────────────────────────────────────

app.get('/api/seguridad/ordenes-vehiculo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { estado, mine } = req.query;
    const req2 = pool.request();
    let q = `SELECT ov.*, ISNULL(v.Marca+' '+v.Modelo+' ('+v.Placa+')','Sin vehículo') AS VehiculoNombre,
             (SELECT ova.OperadorId, ova.Matricula, ova.Nombre FROM OrdenesVehiculoAlumnos ova WHERE ova.OrdenVehiculoId = ov.OrdenVehiculoId FOR JSON PATH) AS AlumnosJson
             FROM OrdenesVehiculo ov LEFT JOIN Vehiculos v ON ov.VehiculoId=v.VehiculoId WHERE 1=1`;
    if (estado) { q += ' AND ov.Estado=@estado'; req2.input('estado', sql.NVarChar(50), estado); }
    if (mine)   { q += ' AND ov.Solicitante=@sol'; req2.input('sol', sql.NVarChar(200), req.usuario?.nombre || ''); }
    q += ' ORDER BY ov.FechaCreacion DESC';
    const r = await req2.query(q);
    const records = r.recordset.map(o => {
      const { AlumnosJson, ...rest } = o;
      return { ...rest, Alumnos: AlumnosJson ? JSON.parse(AlumnosJson) : [] };
    });
    res.json(records);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/seguridad/ordenes-vehiculo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d          = req.body;
    const solicitante = req.usuario?.nombre || '';
    const r = await pool.request()
      .input('VehiculoId',          sql.Int,           d.VehiculoId ? Number(d.VehiculoId) : null)
      .input('Solicitante',         sql.NVarChar(200), solicitante)
      .input('Destino',             sql.NVarChar(300), d.Destino            || null)
      .input('Motivo',              sql.NVarChar(500), d.Motivo             || null)
      .input('FechaSalidaEstimada', sql.Date,          d.FechaSalidaEstimada|| null)
      .input('HoraSalidaEstimada',  sql.NVarChar(10),  d.HoraSalidaEstimada || null)
      .input('Pasajeros',           sql.Int,           d.Pasajeros ? Number(d.Pasajeros) : null)
      .input('Observaciones',       sql.NVarChar(4000),d.Observaciones      || null)
      .query(`INSERT INTO OrdenesVehiculo
        (VehiculoId,Solicitante,Destino,Motivo,FechaSalidaEstimada,HoraSalidaEstimada,Pasajeros,Observaciones)
        VALUES (@VehiculoId,@Solicitante,@Destino,@Motivo,@FechaSalidaEstimada,@HoraSalidaEstimada,@Pasajeros,@Observaciones);
        SELECT SCOPE_IDENTITY() AS id`);
    const ordenId = r.recordset[0].id;
    const folio   = generateSegFolio('SV', ordenId);
    await pool.request().input('id', sql.Int, ordenId).input('Folio', sql.NVarChar(50), folio)
      .query('UPDATE OrdenesVehiculo SET Folio=@Folio WHERE OrdenVehiculoId=@id');
    res.json({ ok: true, ordenId, folio });

    ;(async () => {
      try {
        let vehiculoNombre = '-';
        if (d.VehiculoId) {
          const vr = await pool.request().input('vid', sql.Int, Number(d.VehiculoId))
            .query("SELECT Marca+' '+Modelo+' ('+Placa+')' AS N FROM Vehiculos WHERE VehiculoId=@vid");
          if (vr.recordset.length) vehiculoNombre = vr.recordset[0].N;
        }
        const encargados = await getEmailsPorRoles(['encargado_vehiculos', 'mentor_lider']);
        console.log(`📧 Solicitud vehículo ${folio}: ${encargados.length} destinatarios → ${JSON.stringify(encargados)}`);
        if (encargados.length)
          sendMail(encargados, `Nueva Solicitud de Vehículo — ${folio}`,
            emailSolicitudVehiculo(folio, vehiculoNombre, d.Destino, d.Motivo, d.FechaSalidaEstimada, d.HoraSalidaEstimada, solicitante));
      } catch (e) { console.log('Email solicitud vehículo:', e.message); }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/ordenes-vehiculo/:id/autorizar', autenticar, soloEncargadoVehiculos, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    await pool.request()
      .input('id',               sql.Int,           id)
      .input('AutorizadoPor',    sql.NVarChar(200), req.usuario?.nombre || '')
      .input('FechaAutorizacion',sql.DateTime2,     new Date())
      .query(`UPDATE OrdenesVehiculo SET Estado='autorizada',AutorizadoPor=@AutorizadoPor,FechaAutorizacion=@FechaAutorizacion WHERE OrdenVehiculoId=@id`);
    res.json({ ok: true });

    ;(async () => {
      try {
        const r = await pool.request().input('id', sql.Int, id).query(`
          SELECT ov.Folio, ov.Destino, ov.Solicitante,
            ISNULL(v.Marca+' '+v.Modelo+' ('+v.Placa+')','Sin vehículo') AS VehiculoNombre
          FROM OrdenesVehiculo ov LEFT JOIN Vehiculos v ON ov.VehiculoId=v.VehiculoId
          WHERE ov.OrdenVehiculoId=@id
        `);
        const orden = r.recordset[0];
        if (!orden) return;
        const emails = await getEmailDeUsuario(orden.Solicitante);
        if (emails.length) sendMail(emails, `Solicitud ${orden.Folio} autorizada`,
          emailVehiculoResuelto(orden.Folio, orden.VehiculoNombre, orden.Destino, 'autorizada', null));
      } catch (e) { console.log('Email autorización vehículo:', e.message); }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/ordenes-vehiculo/:id/rechazar', autenticar, soloEncargadoVehiculos, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { MotivoRechazo } = req.body;
    await pool.request()
      .input('id',            sql.Int,           id)
      .input('AutorizadoPor', sql.NVarChar(200), req.usuario?.nombre || '')
      .input('MotivoRechazo', sql.NVarChar(500), MotivoRechazo || null)
      .query(`UPDATE OrdenesVehiculo SET Estado='rechazada',AutorizadoPor=@AutorizadoPor,MotivoRechazo=@MotivoRechazo WHERE OrdenVehiculoId=@id`);
    res.json({ ok: true });

    ;(async () => {
      try {
        const r = await pool.request().input('id', sql.Int, id).query(`
          SELECT ov.Folio, ov.Destino, ov.Solicitante,
            ISNULL(v.Marca+' '+v.Modelo+' ('+v.Placa+')','Sin vehículo') AS VehiculoNombre
          FROM OrdenesVehiculo ov LEFT JOIN Vehiculos v ON ov.VehiculoId=v.VehiculoId
          WHERE ov.OrdenVehiculoId=@id
        `);
        const orden = r.recordset[0];
        if (!orden) return;
        const emails = await getEmailDeUsuario(orden.Solicitante);
        if (emails.length) sendMail(emails, `Solicitud ${orden.Folio} rechazada`,
          emailVehiculoResuelto(orden.Folio, orden.VehiculoNombre, orden.Destino, 'rechazada', MotivoRechazo));
      } catch (e) { console.log('Email rechazo vehículo:', e.message); }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/ordenes-vehiculo/:id/salida', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { KmInicial, FotoSalidaFrontal, FotoSalidaTrasero, FotoSalidaLateralIzq, FotoSalidaLateralDer } = req.body;
    await pool.request()
      .input('id',                   sql.Int,           id)
      .input('HoraSalidaReal',       sql.DateTime2,     new Date())
      .input('KmInicial',            sql.Decimal(10,2), KmInicial ? Number(KmInicial) : null)
      .input('RegistradoPorSalida',  sql.NVarChar(200), req.usuario?.nombre || '')
      .input('FotoSalidaFrontal',    sql.NVarChar(500), FotoSalidaFrontal    || null)
      .input('FotoSalidaTrasero',    sql.NVarChar(500), FotoSalidaTrasero    || null)
      .input('FotoSalidaLateralIzq', sql.NVarChar(500), FotoSalidaLateralIzq || null)
      .input('FotoSalidaLateralDer', sql.NVarChar(500), FotoSalidaLateralDer || null)
      .query(`UPDATE OrdenesVehiculo SET
        Estado='en_curso', HoraSalidaReal=@HoraSalidaReal, KmInicial=@KmInicial, RegistradoPorSalida=@RegistradoPorSalida,
        FotoSalidaFrontal=COALESCE(@FotoSalidaFrontal, FotoSalidaFrontal),
        FotoSalidaTrasero=COALESCE(@FotoSalidaTrasero, FotoSalidaTrasero),
        FotoSalidaLateralIzq=COALESCE(@FotoSalidaLateralIzq, FotoSalidaLateralIzq),
        FotoSalidaLateralDer=COALESCE(@FotoSalidaLateralDer, FotoSalidaLateralDer)
        WHERE OrdenVehiculoId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/ordenes-vehiculo/:id/llegada', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { KmFinal, Observaciones, FotoLlegadaFrontal, FotoLlegadaTrasero, FotoLlegadaLateralIzq, FotoLlegadaLateralDer } = req.body;
    await pool.request()
      .input('id',                    sql.Int,           id)
      .input('HoraLlegada',           sql.DateTime2,     new Date())
      .input('KmFinal',               sql.Decimal(10,2), KmFinal ? Number(KmFinal) : null)
      .input('Observaciones',         sql.NVarChar(4000),Observaciones || null)
      .input('RegistradoPorLlegada',  sql.NVarChar(200), req.usuario?.nombre || '')
      .input('FotoLlegadaFrontal',    sql.NVarChar(500), FotoLlegadaFrontal    || null)
      .input('FotoLlegadaTrasero',    sql.NVarChar(500), FotoLlegadaTrasero    || null)
      .input('FotoLlegadaLateralIzq', sql.NVarChar(500), FotoLlegadaLateralIzq || null)
      .input('FotoLlegadaLateralDer', sql.NVarChar(500), FotoLlegadaLateralDer || null)
      .query(`UPDATE OrdenesVehiculo SET
        Estado='completada', HoraLlegada=@HoraLlegada, KmFinal=@KmFinal, Observaciones=@Observaciones, RegistradoPorLlegada=@RegistradoPorLlegada,
        FotoLlegadaFrontal=@FotoLlegadaFrontal, FotoLlegadaTrasero=@FotoLlegadaTrasero,
        FotoLlegadaLateralIzq=@FotoLlegadaLateralIzq, FotoLlegadaLateralDer=@FotoLlegadaLateralDer
        WHERE OrdenVehiculoId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/seguridad/ordenes-vehiculo/:id/km', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { KmInicial, KmFinal } = req.body;
    const rq = pool.request().input('id', sql.Int, id);
    const sets = [];
    if (KmInicial !== undefined) {
      rq.input('KmInicial', sql.Decimal(10,2), KmInicial != null && KmInicial !== '' ? Number(KmInicial) : null);
      sets.push('KmInicial=@KmInicial');
    }
    if (KmFinal !== undefined) {
      rq.input('KmFinal', sql.Decimal(10,2), KmFinal != null && KmFinal !== '' ? Number(KmFinal) : null);
      sets.push('KmFinal=@KmFinal');
    }
    if (!sets.length) return res.status(400).json({ error: 'Nada que actualizar' });
    await rq.query(`UPDATE OrdenesVehiculo SET ${sets.join(', ')} WHERE OrdenVehiculoId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── DELETE endpoints Seguridad ────────────────────────────────────────────────

app.delete('/api/seguridad/vehiculos/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query('UPDATE Vehiculos SET Activo=0 WHERE VehiculoId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/seguridad/semirremolques/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query('UPDATE Semirremolques SET Activo=0 WHERE SemirremolqueId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/seguridad/extintores/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query('UPDATE Extintores SET Activo=0 WHERE ExtintorId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/seguridad/visitas/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query(`DELETE FROM dbo.VisitasSeguridad WHERE ${visitasPK}=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/seguridad/rondines/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    await pool.request().input('id', sql.Int, id).query('DELETE FROM RondinesRegistros WHERE RondinId=@id');
    await pool.request().input('id', sql.Int, id).query('DELETE FROM Rondines WHERE RondinId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/seguridad/ordenes-vehiculo/:id', autenticar, soloAdminOJefeSeg, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .query("DELETE FROM OrdenesVehiculo WHERE OrdenVehiculoId=@id AND Estado IN ('pendiente','rechazada')");
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Dashboard de Seguridad ────────────────────────────────────────────────────

app.get('/api/seguridad/dashboard', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const hoy = new Date().toISOString().substring(0, 10);
    const safe = async (fn) => { try { return await fn() } catch { return null } };
    const [rondines, visitas, vehiculos, incidencias] = await Promise.all([
      safe(() => pool.request().input('hoy', sql.Date, hoy).query(
        `SELECT COUNT(*) AS hoy, SUM(CASE WHEN Estado='en_curso' THEN 1 ELSE 0 END) AS activos
         FROM dbo.Rondines WHERE CAST(FechaCreacion AS DATE)=@hoy`)),
      safe(() => pool.request().input('hoy', sql.Date, hoy).query(
        `SELECT COUNT(*) AS hoy, SUM(CASE WHEN HoraSalida IS NULL THEN 1 ELSE 0 END) AS activos
         FROM dbo.VisitasSeguridad WHERE CAST(FechaCreacion AS DATE)=@hoy`)),
      safe(() => pool.request().query(`SELECT Estado, COUNT(*) AS total FROM dbo.OrdenesVehiculo GROUP BY Estado`)),
      safe(() => pool.request().query(`SELECT COUNT(*) AS total FROM dbo.RondinesRegistros WHERE TieneIncidencia=1`)),
    ]);
    const estadosV = {};
    (vehiculos?.recordset || []).forEach(r => { estadosV[r.Estado] = r.total; });
    res.json({
      rondinesHoy:         rondines?.recordset[0]?.hoy     || 0,
      rondinesActivos:     rondines?.recordset[0]?.activos  || 0,
      visitasHoy:          visitas?.recordset[0]?.hoy       || 0,
      visitasAdentro:      visitas?.recordset[0]?.activos   || 0,
      vehiculosPendientes: estadosV.pendiente  || 0,
      vehiculosEnCurso:    estadosV.en_curso   || 0,
      totalIncidencias:    incidencias?.recordset[0]?.total || 0,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── UPLOAD FOTOS (Cloudinary) ───────────────────────────────────────────────
app.post('/api/upload/foto-vehiculo', autenticar, async (req, res) => {
  try {
    const { base64 } = req.body;
    if (!base64) return res.status(400).json({ error: 'No se recibió imagen' });
    const result = await cloudinary.uploader.upload(base64, {
      folder: 'vehiculos',
      resource_type: 'image',
    });
    res.json({ url: result.secure_url });
  } catch (err) {
    console.log('❌ Error Cloudinary vehiculo:', err.message);
    res.status(500).json({ error: err.message || 'No se pudo subir la imagen' });
  }
});


app.post('/api/upload/foto-rondin', autenticar, async (req, res) => {
  try {
    const { base64 } = req.body;
    if (!base64) return res.status(400).json({ error: 'No se recibió imagen' });
    const result = await cloudinary.uploader.upload(base64, {
      folder: 'rondines',
      resource_type: 'image',
    });
    console.log(`✅ Foto subida a Cloudinary: ${result.secure_url}`);
    res.json({ url: result.secure_url });
  } catch (err) {
    console.log('❌ Error Cloudinary:', err.http_code, err.message, JSON.stringify(err));
    res.status(500).json({ error: err.message || 'No se pudo subir la imagen' });
  }
});

app.post('/api/upload/foto-dvir', autenticar, async (req, res) => {
  try {
    const { base64 } = req.body;
    if (!base64) return res.status(400).json({ error: 'No se recibió imagen' });
    const result = await cloudinary.uploader.upload(base64, {
      folder: 'dvir',
      resource_type: 'image',
    });
    res.json({ url: result.secure_url });
  } catch (err) {
    res.status(500).json({ error: err.message || 'No se pudo subir la imagen' });
  }
});

// ── Administración de permisos ────────────────────────────────────────────────
app.get('/api/admin/permisos', autenticar, async (req, res) => {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Sin acceso' });
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT Rol, Vista FROM dbo.PermisosRol ORDER BY Rol, Vista');
    const mapa = {};
    for (const row of r.recordset) {
      if (!mapa[row.Rol]) mapa[row.Rol] = [];
      mapa[row.Rol].push(row.Vista);
    }
    res.json(mapa);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/admin/permisos/:rol', autenticar, async (req, res) => {
  if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Sin acceso' });
  try {
    if (!ensurePool(res)) return;
    const rol = req.params.rol;
    const { vistas } = req.body;
    if (!rol || !Array.isArray(vistas)) return res.status(400).json({ error: 'Faltan datos' });
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      await tx.request().input('rol', sql.NVarChar(50), rol).query('DELETE FROM dbo.PermisosRol WHERE Rol=@rol');
      const unique = [...new Set(vistas)];
      for (const vista of unique) {
        await tx.request()
          .input('rol', sql.NVarChar(50), rol)
          .input('vista', sql.NVarChar(50), vista)
          .query('INSERT INTO dbo.PermisosRol (Rol, Vista) VALUES (@rol, @vista)');
      }
      await tx.commit();
    } catch (txErr) {
      await tx.rollback();
      throw txErr;
    }
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Endpoints públicos (sin autenticación) ────────────────────────────────────

app.get('/api/public/vehiculos', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .query('SELECT VehiculoId, Marca, Modelo, Placa, Color, Capacidad FROM Vehiculos WHERE Activo=1 ORDER BY Marca, Modelo');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/usuarios', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT UsuarioId, Nombre FROM dbo.Usuarios WHERE Activo=1 ORDER BY Nombre');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/generaciones', async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const r = await poolUDAT.request().query('SELECT GeneracionId, Nombre FROM dbo.Generacion ORDER BY Nombre DESC');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/alumnos-por-generacion', async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const genId = Number(req.query.genId);
    if (!genId) return res.status(400).json({ error: 'genId requerido' });
    const r = await poolUDAT.request().input('genId', sql.Int, genId).query(`
      WITH AplicacionUnica AS (
        SELECT OperadorId, ROW_NUMBER() OVER (PARTITION BY OperadorId ORDER BY FechaAplicacion DESC) AS rn
        FROM dbo.Aplicacion WHERE GeneracionId = @genId AND (Eliminado = 0 OR Eliminado IS NULL)
      )
      SELECT o.OperadorId, o.Matricula,
        LTRIM(RTRIM(ISNULL(o.Nombre,'') + ' ' + ISNULL(o.ApellidoPaterno,'') + ' ' + ISNULL(o.ApellidoMaterno,''))) AS Nombre
      FROM dbo.Operador o
      INNER JOIN AplicacionUnica a ON a.OperadorId = o.OperadorId AND a.rn = 1
      WHERE (o.Eliminado = 0 OR o.Eliminado IS NULL)
      ORDER BY o.Matricula
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/operadores-opt', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const empresaId = Number(req.query.empresaId);
    if (!empresaId || ![1, 10].includes(empresaId))
      return res.status(400).json({ error: 'empresaId debe ser 1 (ALA) o 10 (LARMEX)' });
    const r = await pool.request().input('empresaId', sql.Int, empresaId).query(`
      SELECT OperadorNombre
      FROM [STG].[OperadoresHomologados]
      WHERE EmpresaId = @empresaId
      ORDER BY OperadorNombre
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Portales personalizados ───────────────────────────────────────────────────

app.get('/api/portales', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT * FROM dbo.Portales ORDER BY Nombre');
    const pf = await pool.request().query('SELECT * FROM dbo.PortalFormularios');
    const cal = await pool.request().query('SELECT * FROM dbo.PortalCalendario ORDER BY Orden');
    const portales = r.recordset.map(p => ({
      ...p,
      formularioIds: pf.recordset.filter(f => f.PortalId === p.PortalId).map(f => f.FormularioId),
      calendario: cal.recordset.filter(c => c.PortalId === p.PortalId),
    }));
    res.json(portales);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/portales', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { nombre, slug, descripcion, formularioIds, calendario } = req.body;
    if (!nombre || !slug) return res.status(400).json({ error: 'nombre y slug requeridos' });
    const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const r = await pool.request()
      .input('n', sql.NVarChar(200), nombre)
      .input('s', sql.NVarChar(100), cleanSlug)
      .input('d', sql.NVarChar(500), descripcion || null)
      .query('INSERT INTO dbo.Portales(Nombre,Slug,Descripcion) OUTPUT INSERTED.PortalId VALUES(@n,@s,@d)');
    const portalId = r.recordset[0].PortalId;
    for (const fid of (formularioIds || [])) {
      await pool.request()
        .input('pid', sql.Int, portalId)
        .input('fid', sql.Int, fid)
        .query('INSERT INTO dbo.PortalFormularios(PortalId,FormularioId) VALUES(@pid,@fid)');
    }
    for (let ci = 0; ci < (calendario || []).length; ci++) {
      const c = calendario[ci];
      await pool.request()
        .input('pid', sql.Int, portalId)
        .input('fid', sql.Int, c.formularioId)
        .input('si', sql.Int, c.semanaInicio)
        .input('da', sql.Int, c.diasActiva || 7)
        .input('pf', sql.NVarChar(200), c.perfil || null)
        .input('em', sql.NVarChar(100), c.empresa || null)
        .input('o', sql.Int, ci)
        .query('INSERT INTO dbo.PortalCalendario(PortalId,FormularioId,SemanaInicio,DiasActiva,Perfil,Empresa,Orden) VALUES(@pid,@fid,@si,@da,@pf,@em,@o)');
    }
    res.json({ PortalId: portalId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/portales/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { nombre, slug, descripcion, activo, formularioIds, calendario } = req.body;
    const cleanSlug = slug ? slug.toLowerCase().replace(/[^a-z0-9-]/g, '') : undefined;
    const rq = pool.request().input('id', sql.Int, id);
    const sets = [];
    if (nombre !== undefined) { rq.input('n', sql.NVarChar(200), nombre); sets.push('Nombre=@n'); }
    if (cleanSlug !== undefined) { rq.input('s', sql.NVarChar(100), cleanSlug); sets.push('Slug=@s'); }
    if (descripcion !== undefined) { rq.input('d', sql.NVarChar(500), descripcion || null); sets.push('Descripcion=@d'); }
    if (activo !== undefined) { rq.input('a', sql.Bit, activo); sets.push('Activo=@a'); }
    if (sets.length) await rq.query(`UPDATE dbo.Portales SET ${sets.join(',')} WHERE PortalId=@id`);
    if (formularioIds !== undefined) {
      await pool.request().input('id', sql.Int, id).query('DELETE FROM dbo.PortalFormularios WHERE PortalId=@id');
      for (const fid of (formularioIds || [])) {
        await pool.request()
          .input('pid', sql.Int, id)
          .input('fid', sql.Int, fid)
          .query('INSERT INTO dbo.PortalFormularios(PortalId,FormularioId) VALUES(@pid,@fid)');
      }
    }
    if (calendario !== undefined) {
      await pool.request().input('id', sql.Int, id).query('DELETE FROM dbo.PortalCalendario WHERE PortalId=@id');
      for (let ci = 0; ci < (calendario || []).length; ci++) {
        const c = calendario[ci];
        await pool.request()
          .input('pid', sql.Int, id)
          .input('fid', sql.Int, c.formularioId ?? c.FormularioId)
          .input('si', sql.Int, c.semanaInicio ?? c.SemanaInicio ?? 0)
          .input('da', sql.Int, c.diasActiva ?? c.DiasActiva ?? 7)
          .input('pf', sql.NVarChar(200), c.perfil || c.Perfil || null)
          .input('em', sql.NVarChar(100), c.empresa || c.Empresa || null)
          .input('o', sql.Int, ci)
          .query('INSERT INTO dbo.PortalCalendario(PortalId,FormularioId,SemanaInicio,DiasActiva,Perfil,Empresa,Orden) VALUES(@pid,@fid,@si,@da,@pf,@em,@o)');
      }
    }
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/portales/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    await pool.request().input('id', sql.Int, id).query('DELETE FROM dbo.PortalCalendario WHERE PortalId=@id');
    await pool.request().input('id', sql.Int, id).query('DELETE FROM dbo.PortalFormularios WHERE PortalId=@id');
    await pool.request().input('id', sql.Int, id).query('DELETE FROM dbo.Portales WHERE PortalId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/portal/:slug', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const slug = req.params.slug;
    const p = await pool.request().input('s', sql.NVarChar(100), slug)
      .query('SELECT * FROM dbo.Portales WHERE Slug=@s AND Activo=1');
    if (!p.recordset[0]) return res.status(404).json({ error: 'Portal no encontrado' });
    const portal = p.recordset[0];
    const f = await pool.request().input('pid', sql.Int, portal.PortalId)
      .query(`SELECT f.FormularioId, f.Nombre, f.Descripcion, f.Slug
              FROM dbo.Formularios f
              INNER JOIN dbo.PortalFormularios pf ON pf.FormularioId=f.FormularioId
              WHERE pf.PortalId=@pid
              ORDER BY f.Nombre`);
    // Include calendario info
    const cal = await pool.request().input('pid', sql.Int, portal.PortalId)
      .query('SELECT * FROM dbo.PortalCalendario WHERE PortalId=@pid ORDER BY Orden');
    const hasCalendario = cal.recordset.length > 0;
    res.json({ ...portal, formularios: f.recordset, calendario: cal.recordset, hasCalendario });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/public/alumno-egreso — fecha de egreso de un alumno por matrícula
// GET /api/public/perfiles-opt — perfiles distintos de sCasaAsignada
app.get('/api/public/perfiles-opt', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT DISTINCT sCasaAsignada
      FROM dbo.OperacionesUDAT
      WHERE sCasaAsignada IS NOT NULL AND sCasaAsignada <> ''
      ORDER BY sCasaAsignada`);
    res.json(r.recordset.map(x => x.sCasaAsignada));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/public/alumno-egreso', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const matricula = req.query.matricula;
    if (!matricula) return res.status(400).json({ error: 'matricula requerida' });
    const r = await pool.request()
      .input('m', sql.NVarChar(100), matricula)
      .query(`SELECT TOP 1 sPerfil, dFechaEgresoUDATReal, sNumeroGeneracion, sCasaAsignada
              FROM dbo.OperacionesUDAT
              WHERE sPerfil = @m AND dFechaEgresoUDATReal IS NOT NULL
              ORDER BY dFechaEgresoUDATReal DESC`);
    if (!r.recordset[0]) return res.json({ found: false });
    const row = r.recordset[0];
    res.json({
      found: true,
      matricula: row.sPerfil,
      fechaEgreso: row.dFechaEgresoUDATReal,
      generacion: row.sNumeroGeneracion,
      perfil: row.sCasaAsignada || null,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/public/portal/:slug/alumno — formularios disponibles según calendario del alumno
app.get('/api/public/portal/:slug/alumno', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const slug = req.params.slug;
    const matricula = req.query.matricula;
    if (!matricula) return res.status(400).json({ error: 'matricula requerida' });

    const p = await pool.request().input('s', sql.NVarChar(100), slug)
      .query('SELECT * FROM dbo.Portales WHERE Slug=@s AND Activo=1');
    if (!p.recordset[0]) return res.status(404).json({ error: 'Portal no encontrado' });
    const portal = p.recordset[0];

    // Get fecha egreso + perfil
    const eg = await pool.request().input('m', sql.NVarChar(100), matricula)
      .query(`SELECT TOP 1 dFechaEgresoUDATReal, sCasaAsignada FROM dbo.OperacionesUDAT
              WHERE sPerfil = @m AND dFechaEgresoUDATReal IS NOT NULL
              ORDER BY dFechaEgresoUDATReal DESC`);
    if (!eg.recordset[0]) return res.json({ ...portal, formularios: [], mensaje: 'Sin fecha de egreso registrada' });
    const fechaEgreso = new Date(eg.recordset[0].dFechaEgresoUDATReal);
    const alumnoPerfil = (eg.recordset[0].sCasaAsignada || '').trim();

    // Get calendario rules
    const cal = await pool.request().input('pid', sql.Int, portal.PortalId)
      .query('SELECT * FROM dbo.PortalCalendario WHERE PortalId=@pid ORDER BY Orden');

    if (!cal.recordset.length) {
      // No calendar rules, show all forms
      const f = await pool.request().input('pid', sql.Int, portal.PortalId)
        .query(`SELECT f.FormularioId, f.Nombre, f.Descripcion, f.Slug
                FROM dbo.Formularios f
                INNER JOIN dbo.PortalFormularios pf ON pf.FormularioId=f.FormularioId
                WHERE pf.PortalId=@pid ORDER BY f.Nombre`);
      return res.json({ ...portal, formularios: f.recordset, fechaEgreso, semanaActual: null, perfil: alumnoPerfil });
    }

    // Calculate current week since egreso
    const now = new Date();
    const diffMs = now - fechaEgreso;
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const semanaActual = Math.floor(diffDays / 7) + 1;

    // Filter forms by calendar rules (time + perfil)
    const formIdsActivos = [];
    for (const rule of cal.recordset) {
      const esCualquier = rule.SemanaInicio === 0;
      const diaInicioRegla = (rule.SemanaInicio - 1) * 7;
      const diaFinRegla = diaInicioRegla + rule.DiasActiva;
      const timeOk = esCualquier || (diffDays >= diaInicioRegla && diffDays < diaFinRegla);
      const perfilOk = !rule.Perfil || rule.Perfil.trim() === '' || rule.Perfil.trim().toLowerCase() === alumnoPerfil.toLowerCase();
      if (timeOk && perfilOk) {
        formIdsActivos.push(rule.FormularioId);
      }
    }

    if (!formIdsActivos.length) {
      return res.json({ ...portal, formularios: [], fechaEgreso, semanaActual, perfil: alumnoPerfil, mensaje: 'No tienes encuestas pendientes en este momento.' });
    }

    const f = await pool.request().input('pid', sql.Int, portal.PortalId)
      .query(`SELECT f.FormularioId, f.Nombre, f.Descripcion, f.Slug
              FROM dbo.Formularios f
              INNER JOIN dbo.PortalFormularios pf ON pf.FormularioId=f.FormularioId
              WHERE pf.PortalId=@pid AND f.FormularioId IN (${formIdsActivos.join(',')})
              ORDER BY f.Nombre`);

    res.json({ ...portal, formularios: f.recordset, fechaEgreso, semanaActual, perfil: alumnoPerfil });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Seguimiento OPT ─────────────────────────────────────────────────────
app.get('/api/seguimiento-opt', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const portalId = req.query.portalId ? Number(req.query.portalId) : null;

    // 1. Get portals with calendar rules
    const portalesRes = await pool.request().query(`
      SELECT p.* FROM dbo.Portales p
      WHERE EXISTS (SELECT 1 FROM dbo.PortalCalendario c WHERE c.PortalId=p.PortalId)`);
    const portales = portalesRes.recordset;
    if (!portales.length) return res.json({ portales: [], alumnos: [] });

    // Filter to specific portal if requested
    const targetPortales = portalId ? portales.filter(p => p.PortalId === portalId) : portales;
    if (!targetPortales.length) return res.json({ portales, alumnos: [] });

    const targetIds = targetPortales.map(p => p.PortalId);

    // 2. Get calendar rules for target portals
    const calRes = await pool.request().query(`
      SELECT c.*, f.Nombre AS FormularioNombre, f.Slug AS FormularioSlug
      FROM dbo.PortalCalendario c
      JOIN dbo.Formularios f ON f.FormularioId=c.FormularioId
      WHERE c.PortalId IN (${targetIds.join(',')})
      ORDER BY c.PortalId, c.Orden`);
    const reglas = calRes.recordset;

    // 3. Get all active OPT students (exclude Baja)
    const alumnosRes = await pool.request().query(`
      SELECT sPerfil AS Matricula,
             sNombreCompleto AS Nombre,
             sNumeroGeneracion AS Generacion,
             sCasaAsignada AS Perfil,
             dFechaEgresoUDATReal AS FechaEgreso,
             sEstatus AS Estatus,
             iIdEmpresa,
             CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'Otro' END AS Empresa,
             sUnidadNegocio AS UnidadNegocioOps,
             sTelefono AS Telefono
      FROM dbo.OperacionesUDAT
      WHERE dFechaEgresoUDATReal IS NOT NULL
        AND dFechaEgresoUDATReal > '1901-01-01'
        AND (sEstatus IS NULL OR sEstatus NOT LIKE '%Baja%')
      ORDER BY sNombreCompleto`);
    const alumnos = alumnosRes.recordset;

    // 4. Get formulario IDs involved in calendar rules
    const formIds = [...new Set(reglas.map(r => r.FormularioId))];
    if (!formIds.length) return res.json({ portales, alumnos: [] });

    // 5. Find ALL alumno-type questions (not filtered by form, since responses may reference older PreguntaIds)
    const alumnoQRes = await pool.request().query(`
      SELECT p.PreguntaId
      FROM dbo.FormPreguntas p
      WHERE p.TipoRespuesta='alumno'`);
    const alumnoPreguntas = alumnoQRes.recordset;

    // 6. Get all responses for these forms with their alumno field values
    const respRes = await pool.request().query(`
      SELECT r.RespuestaId, r.FormularioId, r.FechaEnvio, r.OperadorNombre,
             rv.Valor AS AlumnoValor
      FROM dbo.FormRespuestas r
      LEFT JOIN dbo.FormRespuestaValores rv ON rv.RespuestaId=r.RespuestaId
        AND rv.PreguntaId IN (${alumnoPreguntas.length ? alumnoPreguntas.map(q => q.PreguntaId).join(',') : '0'})
      WHERE r.FormularioId IN (${formIds.join(',')})`);

    // Build a map: matricula -> { formId -> [fechas] }
    const respuestasPorAlumno = {};
    for (const r of respRes.recordset) {
      let matricula = null;
      if (r.AlumnoValor) {
        try {
          const parsed = JSON.parse(r.AlumnoValor);
          matricula = parsed.matricula || null;
        } catch { /* not JSON, try direct */ }
      }
      if (!matricula) {
        // Fallback: use OperadorNombre to try to match
        continue;
      }
      if (!respuestasPorAlumno[matricula]) respuestasPorAlumno[matricula] = {};
      if (!respuestasPorAlumno[matricula][r.FormularioId]) respuestasPorAlumno[matricula][r.FormularioId] = [];
      respuestasPorAlumno[matricula][r.FormularioId].push(r.FechaEnvio);
    }

    // 7. Build tracking per alumno
    const now = new Date();
    const resultado = alumnos.map(al => {
      const fechaEgreso = new Date(al.FechaEgreso);
      const diffMs = now - fechaEgreso;
      const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
      const semanaActual = diffDays >= 0 ? Math.floor(diffDays / 7) + 1 : 0;

      // Get applicable rules for this student (matching perfil and empresa)
      const reglasAlumno = reglas.filter(r => {
        const portalOk = targetIds.includes(r.PortalId);
        const perfilOk = !r.Perfil || r.Perfil.trim() === '' ||
          r.Perfil.trim().toLowerCase() === (al.Perfil || '').trim().toLowerCase();
        const empresaOk = !r.Empresa || r.Empresa.trim() === '' ||
          r.Empresa.trim().toLowerCase() === (al.Empresa || '').trim().toLowerCase();
        return portalOk && perfilOk && empresaOk;
      });

      const encuestas = reglasAlumno.map(r => {
        const diaInicio = (r.SemanaInicio - 1) * 7;
        const diaFin = diaInicio + r.DiasActiva;
        const respondidas = (respuestasPorAlumno[al.Matricula] || {})[r.FormularioId] || [];
        // Check if responded within the rule's window
        const respondida = respondidas.some(fecha => {
          const fResp = new Date(fecha);
          const diffResp = Math.floor((fResp - fechaEgreso) / (1000 * 60 * 60 * 24));
          return diffResp >= diaInicio && diffResp < diaFin;
        });
        // Also check if responded at all for this form (any time)
        const respondidaAlguna = respondidas.length > 0;

        let estado = 'pendiente';
        if (respondida || respondidaAlguna) {
          estado = 'completada';
        } else if (diffDays >= diaFin) {
          estado = 'vencida';
        } else if (diffDays >= diaInicio && diffDays < diaFin) {
          estado = 'activa';
        } else {
          estado = 'futura';
        }

        return {
          formularioId: r.FormularioId,
          formularioNombre: r.FormularioNombre,
          semanaInicio: r.SemanaInicio,
          diasActiva: r.DiasActiva,
          perfil: r.Perfil,
          estado,
          respondida,
          respondidaAlguna,
          fechaRespuesta: respondida ? respondidas.find(f => {
            const d = Math.floor((new Date(f) - fechaEgreso) / (1000*60*60*24));
            return d >= diaInicio && d < diaFin;
          }) : (respondidaAlguna ? respondidas[respondidas.length - 1] : null),
        };
      });

      const totalEncuestas = encuestas.length;
      const completadas = encuestas.filter(e => e.estado === 'completada').length;
      const vencidas = encuestas.filter(e => e.estado === 'vencida').length;
      const activas = encuestas.filter(e => e.estado === 'activa').length;

      return {
        matricula: al.Matricula,
        nombre: al.Nombre,
        generacion: al.Generacion,
        perfil: al.Perfil,
        fechaEgreso: al.FechaEgreso,
        etapa: al.Estatus || '',
        empresa: al.Empresa || '',
        semanaActual,
        totalEncuestas,
        completadas,
        vencidas,
        activas,
        porcentaje: totalEncuestas ? Math.round((completadas / totalEncuestas) * 100) : 0,
        encuestas,
        unidadNegocioOps: al.UnidadNegocioOps || null,
        empresaId: al.iIdEmpresa,
        telefono: al.Telefono || null,
      };
    });

    // Filter out students with 0 applicable rules
    const filtered = resultado.filter(a => a.totalEncuestas > 0);

    // 8. Batch-load km/hrs from PracticaTractorOPT via UDAT
    if (poolUDAT && filtered.length > 0) {
      try {
        const mats = filtered.map(a => a.matricula).filter(Boolean);
        const matList = mats.map(m => `'${m.replace(/'/g, "''")}'`).join(',');
        const opRes = await poolUDAT.request().query(`
          SELECT OperadorId, Matricula FROM dbo.Operador
          WHERE Matricula IN (${matList}) AND Eliminado = 0`);
        const matToOpId = {};
        for (const r of opRes.recordset) matToOpId[r.Matricula] = r.OperadorId;

        const opIds = Object.values(matToOpId);
        if (opIds.length > 0) {
          const practRes = await poolUDAT.request().query(`
            SELECT t.OperadorId, t.TotalKm, t.TotalMin, t.Registros, t.UltimaFecha, t.DiasConducidos,
              r.NombreUnidadNegocio AS UN, r.UnidadOperativa AS UO, r.EmpresaId AS EmpId
            FROM (
              SELECT OperadorId,
                SUM(ISNULL(KilometrajeFinal,0) - ISNULL(KilometrajeInicial,0)) AS TotalKm,
                SUM(DATEDIFF(MINUTE, FechaHoraInicio, FechaHoraFin)) AS TotalMin,
                COUNT(*) AS Registros,
                MAX(FechaHoraInicio) AS UltimaFecha,
                COUNT(DISTINCT CAST(FechaHoraInicio AS DATE)) AS DiasConducidos,
                MAX(PracticaTractorOPTId) AS LastId
              FROM dbo.PracticaTractorOPT
              WHERE OperadorId IN (${opIds.join(',')}) AND (Eliminado = 0 OR Eliminado IS NULL)
              GROUP BY OperadorId
            ) t
            INNER JOIN dbo.PracticaTractorOPT r ON r.PracticaTractorOPTId = t.LastId`);
          const opIdToData = {};
          for (const r of practRes.recordset) opIdToData[r.OperadorId] = r;

          for (const al of filtered) {
            const opId = matToOpId[al.matricula];
            const d = opId ? opIdToData[opId] : null;
            if (d) {
              const meta = findMeta(d.EmpId, d.UN, d.UO);
              al.totalKm = Math.max(0, d.TotalKm || 0);
              al.totalHrs = Math.round(Math.max(0, d.TotalMin || 0) / 60 * 10) / 10;
              al.metaKm = meta ? meta.metaKm : null;
              al.metaHrs = meta ? meta.metaHrs : null;
              al.pctKm = meta ? Math.round(al.totalKm / meta.metaKm * 100) : null;
              al.pctHrs = meta ? Math.round(al.totalHrs / meta.metaHrs * 100) : null;
              al.unidadNegocio = meta ? meta.un : (d.UN || null);
              al.unidadOperativa = meta ? meta.uo : (d.UO || null);
              al.ultimaFechaConduccion = d.UltimaFecha || null;
              al.diasConducidos = d.DiasConducidos || 0;
            } else {
              al.totalKm = 0; al.totalHrs = 0; al.metaKm = null; al.metaHrs = null; al.pctKm = null; al.pctHrs = null;
              al.unidadNegocio = al.unidadNegocioOps || null;
              al.unidadOperativa = null;
              al.ultimaFechaConduccion = null;
              al.diasConducidos = 0;
            }
          }
        }
      } catch (e) { console.log('Warn: km/hrs load failed:', e.message); }
    }

    // 8b. Map sUnidadNegocio from OperacionesUDAT to standard UN/UO names
    const unOpsMap = {
      '1': {
        'INT-Import Export': { un: 'INTERNACIONAL', uo: 'Import Export' },
        'INT-Ruta Corta': { un: 'INTERNACIONAL', uo: 'Ruta Corta' },
        'INT-Cruces': { un: 'INTERNACIONAL', uo: 'Cruces' },
        'Intermodal': { un: 'INTERMODAL', uo: null },
        'Automotriz': { un: 'AUTOMOTRIZ', uo: null },
        'AUT-Toyota': { un: 'AUTOMOTRIZ', uo: null },
        'AUT-Op Celaya': { un: 'AUTOMOTRIZ', uo: 'Operaciones Celaya' },
        'AUT-Cuentas Nacionales': { un: 'AUTOMOTRIZ', uo: 'Cuentas Nacionales' },
      },
      '10': {
        'CE-Nacional': { un: 'NACIONAL', uo: null },
        'CE-Aceros': { un: 'NACIONAL', uo: 'ACEROS SWI' },
        'CE-I/E': { un: 'IMPORT-EXPORT', uo: null },
        'CE-Intermodal': { un: 'INTERMODAL', uo: null },
        'FORD': { un: 'FORD', uo: null },
        'GM': { un: 'GM', uo: null },
      },
    };
    for (const al of filtered) {
      if (!al.unidadNegocio && al.unidadNegocioOps) {
        const empMap = unOpsMap[String(al.empresaId)];
        const mapped = empMap ? empMap[al.unidadNegocioOps] : null;
        if (mapped) {
          al.unidadNegocio = mapped.un;
          if (!al.unidadOperativa && mapped.uo) al.unidadOperativa = mapped.uo;
        } else {
          al.unidadNegocio = al.unidadNegocioOps;
        }
      }
      if (al.metaKm == null && al.empresaId === 10) {
        al.metaKm = 16200;
        al.metaHrs = 240;
        al.pctKm = al.totalKm ? Math.round(al.totalKm / 16200 * 100) : 0;
        al.pctHrs = al.totalHrs ? Math.round(al.totalHrs / 240 * 100) : 0;
      }
    }

    // 9. Batch-load promedioEvals (encargado weekly evaluations calificación average)
    if (filtered.length > 0) {
      try {
        const mats = filtered.map(a => a.matricula).filter(Boolean);
        const matList = mats.map(m => `'${m.replace(/'/g, "''")}'`).join(',');

        // Find alumno-type questions to match responses to students
        const alumnoQRes = await pool.request().query(`
          SELECT p.PreguntaId, s.FormularioId
          FROM dbo.FormPreguntas p
          JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
          WHERE p.TipoRespuesta='alumno'`);
        const pregIds = alumnoQRes.recordset.map(q => q.PreguntaId);

        if (pregIds.length > 0) {
          // Get all encargado responses that reference these students
          // Encargado = forms NOT in PortalCalendario (no calendar = encargado portal)
          const evalRes = await pool.request().query(`
            SELECT rv2.RespuestaId, rv2.Valor AS AlumnoVal,
              r.FormularioId
            FROM dbo.FormRespuestaValores rv2
            JOIN dbo.FormRespuestas r ON r.RespuestaId=rv2.RespuestaId
            WHERE rv2.PreguntaId IN (${pregIds.join(',')})
              AND EXISTS (
                SELECT 1 FROM dbo.PortalFormularios pf
                JOIN dbo.Portales p ON p.PortalId=pf.PortalId
                WHERE pf.FormularioId=r.FormularioId
                  AND NOT EXISTS (SELECT 1 FROM dbo.PortalCalendario c WHERE c.PortalId=p.PortalId)
              )`);

          // Map respuestaId -> matricula
          const respToMat = {};
          for (const row of evalRes.recordset) {
            try {
              const parsed = JSON.parse(row.AlumnoVal);
              if (parsed.matricula && mats.includes(parsed.matricula)) {
                respToMat[row.RespuestaId] = parsed.matricula;
              }
            } catch {}
          }

          const respIds = Object.keys(respToMat).map(Number);
          if (respIds.length > 0) {
            // Get escala values for section scoring (seccionOrden >= 2)
            const valRes = await pool.request().query(`
              SELECT rv.RespuestaId, rv.Valor, p.TipoRespuesta, s.Orden AS SeccionOrden
              FROM dbo.FormRespuestaValores rv
              JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
              JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
              WHERE rv.RespuestaId IN (${respIds.join(',')})
                AND p.TipoRespuesta='escala' AND s.Orden >= 2`);

            // Group by respuestaId -> sections -> calificacion
            const respCalif = {};
            for (const v of valRes.recordset) {
              if (!respCalif[v.RespuestaId]) respCalif[v.RespuestaId] = {};
              const key = v.SeccionOrden;
              if (!respCalif[v.RespuestaId][key]) respCalif[v.RespuestaId][key] = { suma: 0, count: 0 };
              const num = parseFloat(v.Valor);
              if (!isNaN(num)) { respCalif[v.RespuestaId][key].suma += num; respCalif[v.RespuestaId][key].count++; }
            }

            // Calculate calificacion per response, then average per student
            const matCalifs = {};
            for (const [rid, secs] of Object.entries(respCalif)) {
              const mat = respToMat[Number(rid)];
              if (!mat) continue;
              const secArr = Object.values(secs).filter(s => s.count > 0);
              if (secArr.length === 0) continue;
              const calif = Math.round(secArr.reduce((sum, s) => sum + s.suma, 0) / secArr.length);
              if (!matCalifs[mat]) matCalifs[mat] = [];
              matCalifs[mat].push(calif);
            }

            for (const al of filtered) {
              const califs = matCalifs[al.matricula];
              al.promedioEvals = califs && califs.length > 0
                ? Math.round(califs.reduce((s, c) => s + c, 0) / califs.length)
                : null;
            }
          }
        }
      } catch (e) { console.log('Warn: promedioEvals load failed:', e.message); }
    }

    for (const al of filtered) { delete al.unidadNegocioOps; delete al.empresaId; }
    res.json({ portales, alumnos: filtered });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/seguimiento-opt/historico — datos históricos por mes/empresa
app.get('/api/seguimiento-opt/historico', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const meses = parseInt(req.query.meses) || 12;

    // 1. Main aggregates — liberados by FechaLiberacion, bajas by FechaBaja
    const anio = req.query.anio ? parseInt(req.query.anio) : null;
    const mes = req.query.mes ? parseInt(req.query.mes) : null;
    function buildDateFilter(col) {
      if (anio && mes) return `FORMAT(${col}, 'yyyy-MM') = '${anio}-${String(mes).padStart(2, '0')}'`;
      if (anio) return `YEAR(${col}) = ${anio}`;
      return `${col} >= DATEADD(MONTH, -${meses}, GETDATE())`;
    }
    const dateFilterLib = buildDateFilter('dFechaLiberacionRealOPT');
    const dateFilterBaja = buildDateFilter('dFechaBaja');

    const [libRes, bajaRes] = await Promise.all([
      pool.request().query(`
        SELECT FORMAT(dFechaLiberacionRealOPT, 'yyyy-MM') AS mes,
               CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END AS empresa,
               COUNT(*) AS liberados,
               SUM(CASE WHEN sModuloRemedial IS NOT NULL AND sModuloRemedial <> '' AND sModuloRemedial <> 'No aplica' THEN 1 ELSE 0 END) AS remediales,
               ROUND(AVG(CASE WHEN fSatisfaccionAlumnoFinal > 0 THEN fSatisfaccionAlumnoFinal END) * 100, 1) AS satisfaccionProm,
               ROUND(AVG(CASE WHEN sCalificacionLiberacion IS NOT NULL AND sCalificacionLiberacion <> ''
                 THEN TRY_CAST(sCalificacionLiberacion AS FLOAT) END), 1) AS califLiberacionProm
        FROM dbo.OperacionesUDAT
        WHERE ${dateFilterLib}
          AND dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'
          AND sEstatus = 'Liberado'
          AND dFechaLiberacionRealOPT > '1901-01-01'
        GROUP BY FORMAT(dFechaLiberacionRealOPT, 'yyyy-MM'),
                 CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END`),
      pool.request().query(`
        SELECT FORMAT(dFechaBaja, 'yyyy-MM') AS mes,
               CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END AS empresa,
               COUNT(*) AS bajasOPT
        FROM dbo.OperacionesUDAT
        WHERE ${dateFilterBaja}
          AND dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'
          AND sEstatus = 'Baja' AND sEtapa = 'OPT'
          AND dFechaBaja IS NOT NULL AND dFechaBaja > '1901-01-01'
        GROUP BY FORMAT(dFechaBaja, 'yyyy-MM'),
                 CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END`),
    ]);

    // Merge liberados + bajas into unified rows
    const merged = {};
    for (const r of libRes.recordset) {
      const k = `${r.mes}|${r.empresa}`;
      merged[k] = { mes: r.mes, empresa: r.empresa, liberados: r.liberados, bajasOPT: 0, remediales: r.remediales, satisfaccionProm: r.satisfaccionProm, califLiberacionProm: r.califLiberacionProm };
    }
    for (const r of bajaRes.recordset) {
      const k = `${r.mes}|${r.empresa}`;
      if (!merged[k]) merged[k] = { mes: r.mes, empresa: r.empresa, liberados: 0, bajasOPT: 0, remediales: 0, satisfaccionProm: null, califLiberacionProm: null };
      merged[k].bajasOPT = r.bajasOPT;
    }
    const mainRecords = Object.values(merged).map(r => ({ ...r, total: r.liberados + r.bajasOPT }));
    mainRecords.sort((a, b) => b.mes.localeCompare(a.mes) || a.empresa.localeCompare(b.empresa));
    const dateFilter = dateFilterLib;

    // 2. Cumplimiento registro KM/H — only for liberados, by month
    let kmData = [];
    if (poolUDAT) {
      try {
        const libRes = await pool.request().query(`
          SELECT sPerfil AS Matricula, iIdEmpresa,
                 FORMAT(dFechaLiberacionRealOPT, 'yyyy-MM') AS mesLib,
                 sUnidadNegocio
          FROM dbo.OperacionesUDAT
          WHERE ${dateFilter}
            AND dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'
            AND sEstatus = 'Liberado'`);

        const mats = libRes.recordset.map(r => r.Matricula).filter(Boolean);
        if (mats.length > 0) {
          const matList = mats.map(m => `'${m.replace(/'/g, "''")}'`).join(',');
          const opRes = await poolUDAT.request().query(
            `SELECT OperadorId, Matricula FROM dbo.Operador WHERE Matricula IN (${matList}) AND Eliminado = 0`);
          const matToOpId = {};
          for (const r of opRes.recordset) matToOpId[r.Matricula] = r.OperadorId;

          const opIds = Object.values(matToOpId);
          if (opIds.length > 0) {
            const practRes = await poolUDAT.request().query(`
              SELECT t.OperadorId, t.TotalKm, t.TotalMin,
                r.NombreUnidadNegocio AS UN, r.UnidadOperativa AS UO, r.EmpresaId AS EmpId
              FROM (
                SELECT OperadorId,
                  SUM(ISNULL(KilometrajeFinal,0) - ISNULL(KilometrajeInicial,0)) AS TotalKm,
                  SUM(DATEDIFF(MINUTE, FechaHoraInicio, FechaHoraFin)) AS TotalMin,
                  MAX(PracticaTractorOPTId) AS LastId
                FROM dbo.PracticaTractorOPT
                WHERE OperadorId IN (${opIds.join(',')}) AND (Eliminado = 0 OR Eliminado IS NULL)
                GROUP BY OperadorId
              ) t
              INNER JOIN dbo.PracticaTractorOPT r ON r.PracticaTractorOPTId = t.LastId`);
            const opIdToData = {};
            for (const r of practRes.recordset) opIdToData[r.OperadorId] = r;

            const opIdToMat = {};
            for (const [mat, opId] of Object.entries(matToOpId)) opIdToMat[opId] = mat;

            const libMap = {};
            for (const r of libRes.recordset) libMap[r.Matricula] = r;

            const mesCumplimiento = {};
            for (const [opId, d] of Object.entries(opIdToData)) {
              const mat = opIdToMat[opId];
              if (!mat || !libMap[mat]) continue;
              const lib = libMap[mat];
              const mes = lib.mesLib;
              const empresa = lib.iIdEmpresa === 1 ? 'ALA' : lib.iIdEmpresa === 10 ? 'LARMEX' : 'UDAT';
              const meta = findMeta(d.EmpId, d.UN, d.UO);
              const metaKm = meta ? meta.metaKm : (lib.iIdEmpresa === 10 ? 16200 : null);
              const totalKm = Math.max(0, d.TotalKm || 0);
              const conRegistro = totalKm > 0;
              const cumpleMeta = metaKm ? totalKm >= metaKm : false;

              const key = `${mes}|${empresa}`;
              if (!mesCumplimiento[key]) mesCumplimiento[key] = { mes, empresa, totalAlumnos: 0, conRegistro: 0, cumpleMeta: 0, sumaKm: 0, sumaMetaKm: 0 };
              mesCumplimiento[key].totalAlumnos++;
              if (conRegistro) mesCumplimiento[key].conRegistro++;
              if (cumpleMeta) mesCumplimiento[key].cumpleMeta++;
              mesCumplimiento[key].sumaKm += totalKm;
              if (metaKm) mesCumplimiento[key].sumaMetaKm += metaKm;
            }
            kmData = Object.values(mesCumplimiento);
          }
        }
      } catch (e) { console.log('Warn: historico km load:', e.message); }
    }

    // 3. Evaluaciones semanales promedio by month (from encargado responses)
    let evalData = [];
    try {
      const alumnoQRes = await pool.request().query(`
        SELECT p.PreguntaId FROM dbo.FormPreguntas p WHERE p.TipoRespuesta='alumno'`);
      const pregIds = alumnoQRes.recordset.map(q => q.PreguntaId);
      if (pregIds.length > 0) {
        const evalRes = await pool.request().query(`
          SELECT rv2.RespuestaId, rv2.Valor AS AlumnoVal, r.FechaEnvio
          FROM dbo.FormRespuestaValores rv2
          JOIN dbo.FormRespuestas r ON r.RespuestaId=rv2.RespuestaId
          WHERE rv2.PreguntaId IN (${pregIds.join(',')})
            AND EXISTS (
              SELECT 1 FROM dbo.PortalFormularios pf
              JOIN dbo.Portales p ON p.PortalId=pf.PortalId
              WHERE pf.FormularioId=r.FormularioId
                AND NOT EXISTS (SELECT 1 FROM dbo.PortalCalendario c WHERE c.PortalId=p.PortalId)
            )`);

        const respToMat = {};
        for (const row of evalRes.recordset) {
          try {
            const parsed = JSON.parse(row.AlumnoVal);
            if (parsed.matricula) respToMat[row.RespuestaId] = { mat: parsed.matricula, fecha: row.FechaEnvio };
          } catch {}
        }

        const respIds = Object.keys(respToMat).map(Number);
        if (respIds.length > 0) {
          const valRes = await pool.request().query(`
            SELECT rv.RespuestaId, rv.Valor, p.TipoRespuesta, s.Orden AS SeccionOrden
            FROM dbo.FormRespuestaValores rv
            JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
            JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
            WHERE rv.RespuestaId IN (${respIds.join(',')})
              AND p.TipoRespuesta='escala' AND s.Orden >= 2`);

          const matEmpRes = await pool.request().query(`
            SELECT sPerfil, CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END AS Empresa
            FROM dbo.OperacionesUDAT
            WHERE dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'`);
          const matToEmp = {};
          for (const r of matEmpRes.recordset) matToEmp[r.sPerfil] = r.Empresa;

          const respCalif = {};
          for (const v of valRes.recordset) {
            if (!respCalif[v.RespuestaId]) respCalif[v.RespuestaId] = { suma: 0, count: 0 };
            const num = parseFloat(v.Valor);
            if (!isNaN(num)) { respCalif[v.RespuestaId].suma += num; respCalif[v.RespuestaId].count++; }
          }

          const mesEvalMap = {};
          for (const [rid, data] of Object.entries(respCalif)) {
            const info = respToMat[Number(rid)];
            if (!info || data.count === 0) continue;
            const mes = info.fecha ? new Date(info.fecha).toISOString().slice(0, 7) : null;
            if (!mes) continue;
            const empresa = matToEmp[info.mat] || 'UDAT';
            const calif = Math.round(data.suma / data.count);
            const key = `${mes}|${empresa}`;
            if (!mesEvalMap[key]) mesEvalMap[key] = { mes, empresa, suma: 0, count: 0 };
            mesEvalMap[key].suma += calif;
            mesEvalMap[key].count++;
          }
          evalData = Object.values(mesEvalMap).map(d => ({
            mes: d.mes, empresa: d.empresa,
            promedioEval: Math.round(d.suma / d.count),
            totalEvals: d.count,
          }));
        }
      }
    } catch (e) { console.log('Warn: historico evals load:', e.message); }

    // 4. Encuestas de satisfacción cumplimiento by month
    let encuestaData = [];
    try {
      const calRes = await pool.request().query(`
        SELECT c.FormularioId, c.SemanaInicio, c.DiasActiva, c.PortalId
        FROM dbo.PortalCalendario c
        JOIN dbo.Portales p ON p.PortalId=c.PortalId`);
      const reglas = calRes.recordset;

      if (reglas.length > 0) {
        const formIds = [...new Set(reglas.map(r => r.FormularioId))];
        const alumnoQRes2 = await pool.request().query(`
          SELECT p.PreguntaId FROM dbo.FormPreguntas p WHERE p.TipoRespuesta='alumno'`);
        const aPregIds = alumnoQRes2.recordset.map(q => q.PreguntaId);

        const respRes = await pool.request().query(`
          SELECT r.RespuestaId, r.FormularioId, r.FechaEnvio,
                 rv.Valor AS AlumnoValor
          FROM dbo.FormRespuestas r
          LEFT JOIN dbo.FormRespuestaValores rv ON rv.RespuestaId=r.RespuestaId
            AND rv.PreguntaId IN (${aPregIds.length ? aPregIds.join(',') : '0'})
          WHERE r.FormularioId IN (${formIds.join(',')})`);

        const alumRes = await pool.request().query(`
          SELECT sPerfil AS Matricula, dFechaEgresoUDATReal AS FechaEgreso,
                 CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'UDAT' END AS Empresa,
                 FORMAT(dFechaLiberacionRealOPT, 'yyyy-MM') AS mesLib
          FROM dbo.OperacionesUDAT
          WHERE dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'
            AND sEstatus = 'Liberado'`);

        const respPorAlumno = {};
        for (const r of respRes.recordset) {
          let matricula = null;
          if (r.AlumnoValor) {
            try { const p = JSON.parse(r.AlumnoValor); matricula = p.matricula; } catch {}
          }
          if (!matricula) continue;
          if (!respPorAlumno[matricula]) respPorAlumno[matricula] = {};
          if (!respPorAlumno[matricula][r.FormularioId]) respPorAlumno[matricula][r.FormularioId] = [];
          respPorAlumno[matricula][r.FormularioId].push(r.FechaEnvio);
        }

        const mesEncMap = {};
        for (const al of alumRes.recordset) {
          if (!al.mesLib) continue;
          const fechaEgreso = new Date(al.FechaEgreso);
          let totalEnc = 0, compEnc = 0;
          for (const r of reglas) {
            totalEnc++;
            const resps = (respPorAlumno[al.Matricula] || {})[r.FormularioId] || [];
            if (resps.length > 0) compEnc++;
          }
          if (totalEnc === 0) continue;
          const key = `${al.mesLib}|${al.Empresa}`;
          if (!mesEncMap[key]) mesEncMap[key] = { mes: al.mesLib, empresa: al.Empresa, sumaComp: 0, sumaTotal: 0, alumnos: 0 };
          mesEncMap[key].sumaComp += compEnc;
          mesEncMap[key].sumaTotal += totalEnc;
          mesEncMap[key].alumnos++;
        }
        encuestaData = Object.values(mesEncMap).map(d => ({
          mes: d.mes, empresa: d.empresa,
          pctCumplimiento: d.sumaTotal > 0 ? Math.round(d.sumaComp / d.sumaTotal * 100 * 10) / 10 : 0,
          alumnos: d.alumnos,
        }));
      }
    } catch (e) { console.log('Warn: historico encuestas load:', e.message); }

    res.json({
      resumen: mainRecords,
      kmRegistro: kmData,
      evaluaciones: evalData,
      encuestas: encuestaData,
    });
  } catch (err) { console.log('ERR historico:', err); res.status(500).json({ error: err.message }); }
});

// GET /api/seguimiento-opt/:matricula/evaluaciones — evaluaciones de encargados + respuestas propias
app.get('/api/seguimiento-opt/:matricula/evaluaciones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const matricula = req.params.matricula;

    // Find all alumno-type questions across all forms
    const alumnoQRes = await pool.request().query(`
      SELECT p.PreguntaId, s.FormularioId
      FROM dbo.FormPreguntas p
      JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
      WHERE p.TipoRespuesta='alumno'`);
    const alumnoPreguntas = alumnoQRes.recordset;
    if (!alumnoPreguntas.length) return res.json([]);

    const preguntaIds = alumnoPreguntas.map(q => q.PreguntaId);

    // Find all responses where the alumno field matches this matricula
    const respRes = await pool.request().query(`
      SELECT r.RespuestaId, r.FormularioId, r.FechaEnvio, r.OperadorNombre,
             f.Nombre AS FormularioNombre
      FROM dbo.FormRespuestaValores rv
      JOIN dbo.FormRespuestas r ON r.RespuestaId=rv.RespuestaId
      JOIN dbo.Formularios f ON f.FormularioId=r.FormularioId
      WHERE rv.PreguntaId IN (${preguntaIds.join(',')})
        AND rv.Valor LIKE '%"matricula":"${matricula.replace(/'/g, "''")}"%'
      ORDER BY r.FechaEnvio DESC`);

    // Load question options for severity analysis
    const allRespIds = respRes.recordset.map(r => r.RespuestaId);
    const pregMap = {};
    if (allRespIds.length > 0) {
      const valBatch = await pool.request().query(`
        SELECT DISTINCT rv.PreguntaId
        FROM dbo.FormRespuestaValores rv
        WHERE rv.RespuestaId IN (${allRespIds.join(',')})`);
      const pIds = valBatch.recordset.map(r => r.PreguntaId);
      if (pIds.length > 0) {
        const pRes = await pool.request().query(`
          SELECT p.PreguntaId, p.Texto, p.TipoRespuesta FROM dbo.FormPreguntas p
          WHERE p.PreguntaId IN (${pIds.join(',')})`);
        const oRes = await pool.request().query(`
          SELECT o.PreguntaId, o.Texto, o.Orden FROM dbo.FormOpciones o
          WHERE o.PreguntaId IN (${pIds.join(',')}) ORDER BY o.PreguntaId, o.Orden`);
        for (const p of pRes.recordset) {
          pregMap[p.PreguntaId] = { texto: p.Texto, tipo: p.TipoRespuesta, opciones: [], totalOpciones: 0 };
        }
        for (const o of oRes.recordset) {
          if (pregMap[o.PreguntaId]) { pregMap[o.PreguntaId].opciones.push({ texto: o.Texto, orden: o.Orden }); pregMap[o.PreguntaId].totalOpciones++; }
        }
      }
    }

    const negativeKeywords = ['mal', 'no me', 'difícil', 'dificil', 'problema', 'problemas', 'incómodo', 'incomodo', 'triste', 'miedo', 'preocup', 'estres', 'estrés', 'cansad', 'frustrad', 'insegur', 'confus', 'no he podido', 'afectando'];

    function analyzeSeverity(preguntaId, valor) {
      const preg = pregMap[preguntaId];
      if (!preg) return null;
      if (preg.tipo === 'alumno' || preg.tipo === 'operador_tutor' || preg.tipo === 'opt') return null;
      const val = (valor || '').trim();
      const valLower = val.toLowerCase();

      if ((preg.tipo === 'seleccion' || preg.tipo === 'lista') && preg.totalOpciones >= 2) {
        const selOpt = preg.opciones.find(o => o.texto.trim().toLowerCase() === valLower);
        if (selOpt) {
          const pos = selOpt.orden, total = preg.totalOpciones;
          const pregLower = preg.texto.toLowerCase();
          const firstOptLower = (preg.opciones.find(o => o.orden === 0)?.texto || '').toLowerCase();
          if (total === 2 && /dificult|problema|dificil/.test(pregLower) && pos === 0 && /^s[ií]/i.test(val)) return 'alto';
          if (total >= 3 && /no he tenido|no tuve|sin dificultad|ninguna/.test(firstOptLower) && pos > 0) return 'alto';
          const sev = pos / (total - 1);
          if (sev >= 0.75) return 'alto';
          if (sev >= 0.5) return 'medio';
        }
      }
      if ((preg.tipo === 'si_no_na' || preg.tipo === 'si_no') && valLower === 'no') return 'medio';
      if ((preg.tipo === 'escala' || preg.tipo === 'numero') && preg.totalOpciones >= 2) {
        const num = parseFloat(val);
        if (!isNaN(num)) {
          const maxVal = Math.max(...preg.opciones.map(o => parseFloat(o.texto) || 0));
          if (maxVal > 0) { const r = num / maxVal; if (r <= 0.3) return 'alto'; if (r <= 0.5) return 'medio'; }
        }
      }
      if (preg.tipo === 'texto' || preg.tipo === 'textarea') {
        if (valLower.length > 3) { for (const kw of negativeKeywords) { if (valLower.includes(kw)) return 'medio'; } }
      }
      return null;
    }

    // For each response, get all values
    const evaluaciones = [];
    for (const resp of respRes.recordset) {
      const vRes = await pool.request().input('rid', sql.Int, resp.RespuestaId)
        .query(`SELECT rv.PreguntaId, rv.Valor, p.Texto, p.TipoRespuesta,
                s.SeccionId, s.Titulo AS SeccionTitulo, s.Orden AS SeccionOrden
                FROM dbo.FormRespuestaValores rv
                JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
                JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
                WHERE rv.RespuestaId=@rid ORDER BY s.Orden, p.Orden`);

      // Determine source: check if this form belongs to a calendar portal or not
      const calCheck = await pool.request().input('fid', sql.Int, resp.FormularioId)
        .query(`SELECT TOP 1 p.Nombre AS PortalNombre, 1 AS HasCal
                FROM dbo.PortalCalendario c
                JOIN dbo.Portales p ON p.PortalId=c.PortalId
                WHERE c.FormularioId=@fid`);
      const nocalCheck = await pool.request().input('fid', sql.Int, resp.FormularioId)
        .query(`SELECT TOP 1 p.Nombre AS PortalNombre
                FROM dbo.PortalFormularios pf
                JOIN dbo.Portales p ON p.PortalId=pf.PortalId
                WHERE pf.FormularioId=@fid
                  AND NOT EXISTS (SELECT 1 FROM dbo.PortalCalendario c WHERE c.PortalId=p.PortalId)`);

      const tipo = calCheck.recordset[0] ? 'alumno' : 'encargado';
      const portal = calCheck.recordset[0]?.PortalNombre || nocalCheck.recordset[0]?.PortalNombre || '';

      // Calculate section scores for OPT weekly evaluations (FormularioId=3)
      let secciones = null;
      let calificacion = null;
      if (tipo === 'encargado') {
        const secMap = {};
        for (const v of vRes.recordset) {
          if (v.TipoRespuesta !== 'escala') continue;
          if (v.SeccionOrden < 2) continue;
          const key = v.SeccionOrden;
          if (!secMap[key]) secMap[key] = { titulo: v.SeccionTitulo, orden: v.SeccionOrden, suma: 0, preguntas: 0 };
          const num = parseFloat(v.Valor);
          if (!isNaN(num)) { secMap[key].suma += num; secMap[key].preguntas++; }
        }
        const secArr = Object.values(secMap).sort((a, b) => a.orden - b.orden);
        if (secArr.length > 0) {
          secciones = secArr.map(s => ({ titulo: s.titulo, puntos: s.suma, max: s.preguntas <= 5 ? 100 : 100 }));
          calificacion = Math.round(secArr.reduce((sum, s) => sum + s.suma, 0) / secArr.length);
        }
      }

      let operadorTutor = null;
      for (const v of vRes.recordset) {
        if (v.TipoRespuesta === 'opt' && v.Valor) {
          try { const p = JSON.parse(v.Valor); operadorTutor = p.operador || null; } catch {}
        }
      }

      evaluaciones.push({
        respuestaId: resp.RespuestaId,
        formularioId: resp.FormularioId,
        formularioNombre: resp.FormularioNombre,
        fecha: resp.FechaEnvio,
        operador: resp.OperadorNombre,
        operadorTutor,
        tipo,
        portal,
        secciones,
        calificacion,
        valores: vRes.recordset.map(v => ({
          pregunta: v.Texto,
          tipo: v.TipoRespuesta,
          valor: v.Valor,
          seccionTitulo: v.SeccionTitulo,
          seccionOrden: v.SeccionOrden,
          severity: analyzeSeverity(v.PreguntaId, v.Valor),
        })),
      });
    }

    res.json(evaluaciones);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/seguimiento-opt-alertas — análisis de riesgo por alumno basado en preguntas y opciones reales
app.get('/api/seguimiento-opt-alertas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;

    // 1. Calendar rules
    const calRes = await pool.request().query(`
      SELECT c.PortalId, c.FormularioId, c.SemanaInicio, c.DiasActiva, c.Perfil, c.Empresa
      FROM dbo.PortalCalendario c`);

    // 2. Students in OPT only
    const alumnosRes = await pool.request().query(`
      SELECT sPerfil AS Matricula, sNombreCompleto AS Nombre,
             sNumeroGeneracion AS Generacion, sCasaAsignada AS Perfil,
             dFechaEgresoUDATReal AS FechaEgreso, sEstatus AS Estatus,
             CASE iIdEmpresa WHEN 1 THEN 'ALA' WHEN 10 THEN 'LARMEX' ELSE 'Otro' END AS Empresa
      FROM dbo.OperacionesUDAT
      WHERE dFechaEgresoUDATReal IS NOT NULL AND dFechaEgresoUDATReal > '1901-01-01'
        AND sEstatus LIKE '%OPT%'
      ORDER BY sNombreCompleto`);

    // 2b. Pre-calculate totalSemanasOPT per student
    const semOPTMap = {};
    for (const al of alumnosRes.recordset) {
      const reglasAl = calRes.recordset.filter(r => {
        const pOk = !r.Perfil || r.Perfil.trim() === '' || r.Perfil.trim().toLowerCase() === (al.Perfil || '').trim().toLowerCase();
        const eOk = !r.Empresa || r.Empresa.trim() === '' || r.Empresa.trim().toLowerCase() === al.Empresa.toLowerCase();
        return pOk && eOk;
      });
      semOPTMap[al.Matricula] = reglasAl.length > 0 ? Math.max(...reglasAl.map(r => Math.ceil((r.SemanaInicio * 7 + r.DiasActiva) / 7))) : 9;
    }

    // 3. Load ALL questions with their options (to know the option order/severity)
    const pregRes = await pool.request().query(`
      SELECT p.PreguntaId, p.Texto, p.TipoRespuesta, s.FormularioId
      FROM dbo.FormPreguntas p
      JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId`);
    const opcionesRes = await pool.request().query(`
      SELECT o.PreguntaId, o.Texto, o.Orden
      FROM dbo.FormOpciones o ORDER BY o.PreguntaId, o.Orden`);

    // Build question map: PreguntaId -> { texto, tipo, opciones: [{texto, orden}], totalOpciones }
    const pregMap = {};
    for (const p of pregRes.recordset) {
      pregMap[p.PreguntaId] = { texto: p.Texto, tipo: p.TipoRespuesta, formId: p.FormularioId, opciones: [], totalOpciones: 0 };
    }
    for (const o of opcionesRes.recordset) {
      if (pregMap[o.PreguntaId]) {
        pregMap[o.PreguntaId].opciones.push({ texto: o.Texto, orden: o.Orden });
        pregMap[o.PreguntaId].totalOpciones++;
      }
    }

    // 4. Find alumno-type questions
    const alumnoPregIds = pregRes.recordset.filter(p => p.TipoRespuesta === 'alumno').map(p => p.PreguntaId);
    if (!alumnoPregIds.length) return res.json([]);

    // 5. Get ALL responses referencing an alumno
    const allRespRes = await pool.request().query(`
      SELECT r.RespuestaId, r.FormularioId, r.FechaEnvio,
             rv2.Valor AS AlumnoValor
      FROM dbo.FormRespuestaValores rv2
      JOIN dbo.FormRespuestas r ON r.RespuestaId=rv2.RespuestaId
      WHERE rv2.PreguntaId IN (${alumnoPregIds.join(',')})
        AND rv2.Valor IS NOT NULL AND rv2.Valor LIKE '%"matricula"%'`);

    const respPorAlumno = {};
    for (const r of allRespRes.recordset) {
      try {
        const mat = JSON.parse(r.AlumnoValor).matricula;
        if (!mat) continue;
        if (!respPorAlumno[mat]) respPorAlumno[mat] = [];
        respPorAlumno[mat].push(r.RespuestaId);
      } catch {}
    }

    // 6. Get all answer values WITH PreguntaId so we can look up the question's options
    const allRespIds = [...new Set(Object.values(respPorAlumno).flat())];
    const valoresPorResp = {};
    if (allRespIds.length > 0) {
      const batchSize = 500;
      for (let i = 0; i < allRespIds.length; i += batchSize) {
        const batch = allRespIds.slice(i, i + batchSize);
        const vRes = await pool.request().query(`
          SELECT rv.RespuestaId, rv.PreguntaId, rv.Valor
          FROM dbo.FormRespuestaValores rv
          WHERE rv.RespuestaId IN (${batch.join(',')})`);
        for (const v of vRes.recordset) {
          if (!valoresPorResp[v.RespuestaId]) valoresPorResp[v.RespuestaId] = [];
          valoresPorResp[v.RespuestaId].push(v);
        }
      }
    }

    // 7. Analyze each student
    const now = new Date();
    const negativeKeywords = ['mal', 'no me', 'difícil', 'dificil', 'problema', 'problemas', 'incómodo', 'incomodo', 'triste', 'miedo', 'preocup', 'estres', 'estrés', 'cansad', 'frustrad', 'insegur', 'confus', 'no he podido', 'afectando'];
    const alertas = [];

    for (const al of alumnosRes.recordset) {
      const mat = al.Matricula;
      const respIds = respPorAlumno[mat] || [];
      const flags = [];
      let riesgo = 0;

      // a) Survey completion
      const egreso = new Date(al.FechaEgreso);
      const diffDays = Math.floor((now - egreso) / 86400000);
      const semanaActual = Math.max(1, Math.floor(diffDays / 7) + 1);
      const reglas = calRes.recordset.filter(r => {
        const perfilOk = !r.Perfil || r.Perfil.trim() === '' || r.Perfil.trim().toLowerCase() === (al.Perfil || '').trim().toLowerCase();
        const empresaOk = !r.Empresa || r.Empresa.trim() === '' || r.Empresa.trim().toLowerCase() === al.Empresa.toLowerCase();
        return perfilOk && empresaOk && r.SemanaInicio <= semanaActual;
      });
      const totalSemanasOPT = semOPTMap[mat] || 9;
      const totalAplicables = reglas.length;

      const formRespondidos = new Set();
      for (const rid of respIds) {
        const r = allRespRes.recordset.find(x => x.RespuestaId === rid);
        if (r) formRespondidos.add(r.FormularioId);
      }
      const completadas = reglas.filter(r => formRespondidos.has(r.FormularioId)).length;
      const sinResponder = totalAplicables - completadas;

      if (sinResponder > 0 && totalAplicables > 0) {
        const pct = sinResponder / totalAplicables;
        if (pct >= 0.5) {
          flags.push({ tipo: 'encuestas', nivel: 'alto', mensaje: `${sinResponder} de ${totalAplicables} encuestas sin responder (${Math.round(pct * 100)}%)` });
          riesgo += 30;
        } else if (pct >= 0.25) {
          flags.push({ tipo: 'encuestas', nivel: 'medio', mensaje: `${sinResponder} de ${totalAplicables} encuestas sin responder` });
          riesgo += 15;
        }
      }

      // b) Analyze each answer using real question options
      const alertDetails = [];
      for (const rid of respIds) {
        const valores = valoresPorResp[rid] || [];
        for (const v of valores) {
          const preg = pregMap[v.PreguntaId];
          if (!preg) continue;
          if (preg.tipo === 'alumno' || preg.tipo === 'operador_tutor' || preg.tipo === 'opt') continue;
          const val = (v.Valor || '').trim();
          const valLower = val.toLowerCase();

          // LISTA DESPLEGABLE / SELECCION: analyze based on question pattern
          if ((preg.tipo === 'seleccion' || preg.tipo === 'lista') && preg.totalOpciones >= 2) {
            const selectedOption = preg.opciones.find(o => o.texto.trim().toLowerCase() === valLower);
            if (selectedOption) {
              const position = selectedOption.orden; // 0-based
              const total = preg.totalOpciones;
              const pregLower = preg.texto.toLowerCase();
              const firstOptLower = (preg.opciones.find(o => o.orden === 0)?.texto || '').toLowerCase();

              // Pattern A: "¿dificultad/problema?" with Sí/No (2 opts) where Sí=bad
              const isDifficultyQuestion = /dificult|problema|dificil/.test(pregLower);
              if (total === 2 && isDifficultyQuestion && position === 0 && /^s[ií]/i.test(val)) {
                alertDetails.push({ pregunta: preg.texto, respuesta: val, severity: 'alto' });
                riesgo += 8;
              }
              // Pattern B: first option = "no problems" (e.g. "No he tenido dificultades"), rest = specific issues
              else if (total >= 3 && /no he tenido|no tuve|sin dificultad|ninguna/.test(firstOptLower) && position > 0) {
                alertDetails.push({ pregunta: preg.texto, respuesta: val, severity: 'alto' });
                riesgo += 10;
              }
              // Pattern C: linear scale (Excelente→Muy mal, Muy bien→Muy mal, etc.)
              else {
                const severity = position / (total - 1); // 0=best, 1=worst
                if (severity >= 0.75) {
                  alertDetails.push({ pregunta: preg.texto, respuesta: val, severity: 'alto' });
                  riesgo += 8;
                } else if (severity >= 0.5) {
                  alertDetails.push({ pregunta: preg.texto, respuesta: val, severity: 'medio' });
                  riesgo += 4;
                }
              }
            }
          }

          // SI/NO and SI/NO/NA
          if (preg.tipo === 'si_no_na' || preg.tipo === 'si_no') {
            if (valLower === 'no') {
              alertDetails.push({ pregunta: preg.texto, respuesta: val, severity: 'medio' });
              riesgo += 5;
            }
          }

          // ESCALA NUMÉRICA: value vs max option
          if (preg.tipo === 'escala' || preg.tipo === 'numero') {
            const num = parseFloat(val);
            if (!isNaN(num) && preg.totalOpciones >= 2) {
              const maxVal = Math.max(...preg.opciones.map(o => parseFloat(o.texto) || 0));
              if (maxVal > 0) {
                const ratio = num / maxVal;
                if (ratio <= 0.3) {
                  alertDetails.push({ pregunta: preg.texto, respuesta: `${num}/${maxVal}`, severity: 'alto' });
                  riesgo += 10;
                } else if (ratio <= 0.5) {
                  alertDetails.push({ pregunta: preg.texto, respuesta: `${num}/${maxVal}`, severity: 'medio' });
                  riesgo += 5;
                }
              }
            }
          }

          // TEXTO LIBRE: keyword analysis
          if (preg.tipo === 'texto' || preg.tipo === 'textarea') {
            if (valLower.length > 3) {
              for (const kw of negativeKeywords) {
                if (valLower.includes(kw)) {
                  alertDetails.push({ pregunta: preg.texto, respuesta: val.substring(0, 100), severity: 'medio' });
                  riesgo += 4;
                  break;
                }
              }
            }
          }
        }
      }

      // Group alert details into flags
      const altos = alertDetails.filter(d => d.severity === 'alto');
      const medios = alertDetails.filter(d => d.severity === 'medio');

      if (altos.length > 0) {
        for (const d of altos) {
          flags.push({ tipo: 'respuesta', nivel: 'alto', mensaje: `"${d.pregunta}" → ${d.respuesta}` });
        }
      }
      if (medios.length > 0) {
        if (medios.length <= 3) {
          for (const d of medios) {
            flags.push({ tipo: 'respuesta', nivel: 'medio', mensaje: `"${d.pregunta}" → ${d.respuesta}` });
          }
        } else {
          flags.push({ tipo: 'respuesta', nivel: 'medio', mensaje: `${medios.length} respuestas con indicadores de atención` });
        }
      }

      // c) No encuestas respondidas
      if (respIds.length === 0 && semanaActual >= 3) {
        flags.push({ tipo: 'sin_datos', nivel: 'alto', mensaje: 'Sin ninguna encuesta respondida' });
        riesgo += 25;
      }

      riesgo = Math.min(100, riesgo);

      if (flags.length > 0 || riesgo > 0) {
        alertas.push({
          matricula: mat, nombre: al.Nombre, generacion: al.Generacion,
          perfil: al.Perfil, empresa: al.Empresa, etapa: al.Estatus || '',
          semanaActual, totalSemanasOPT, riesgo, nivelRiesgo: '', flags,
          totalEvaluaciones: respIds.length,
          encuestasCompletadas: completadas, encuestasTotales: totalAplicables,
        });
      }
    }

    // ── Phase 2: Load evaluaciones semanales + km/hrs and add to riesgo ──
    const alertMats = alertas.map(a => a.matricula);
    const allMats = alumnosRes.recordset.map(a => a.Matricula);

    // 2a. Evaluaciones semanales promedio (reuse existing logic)
    try {
      const alumnoQRes2 = await pool.request().query(`
        SELECT p.PreguntaId FROM dbo.FormPreguntas p WHERE p.TipoRespuesta='alumno'`);
      const pregIds2 = alumnoQRes2.recordset.map(q => q.PreguntaId);
      if (pregIds2.length > 0) {
        const matList = allMats.map(m => `'${m.replace(/'/g, "''")}'`).join(',');
        const evalRes = await pool.request().query(`
          SELECT rv2.RespuestaId, rv2.Valor AS AlumnoVal, r.FormularioId
          FROM dbo.FormRespuestaValores rv2
          JOIN dbo.FormRespuestas r ON r.RespuestaId=rv2.RespuestaId
          WHERE rv2.PreguntaId IN (${pregIds2.join(',')})
            AND EXISTS (
              SELECT 1 FROM dbo.PortalFormularios pf
              JOIN dbo.Portales p ON p.PortalId=pf.PortalId
              WHERE pf.FormularioId=r.FormularioId
                AND NOT EXISTS (SELECT 1 FROM dbo.PortalCalendario c WHERE c.PortalId=p.PortalId)
            )`);
        const respToMat2 = {};
        for (const row of evalRes.recordset) {
          try { const p = JSON.parse(row.AlumnoVal); if (p.matricula && allMats.includes(p.matricula)) respToMat2[row.RespuestaId] = p.matricula; } catch {}
        }
        const respIds2 = Object.keys(respToMat2).map(Number);
        if (respIds2.length > 0) {
          const batchSz = 500;
          const valAll = [];
          for (let i = 0; i < respIds2.length; i += batchSz) {
            const batch = respIds2.slice(i, i + batchSz);
            const vr = await pool.request().query(`
              SELECT rv.RespuestaId, rv.Valor, p.TipoRespuesta, s.Orden AS SeccionOrden
              FROM dbo.FormRespuestaValores rv
              JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
              JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
              WHERE rv.RespuestaId IN (${batch.join(',')}) AND p.TipoRespuesta='escala' AND s.Orden >= 2`);
            valAll.push(...vr.recordset);
          }
          const respCalif = {};
          for (const v of valAll) {
            if (!respCalif[v.RespuestaId]) respCalif[v.RespuestaId] = {};
            const key = v.SeccionOrden;
            if (!respCalif[v.RespuestaId][key]) respCalif[v.RespuestaId][key] = { suma: 0, count: 0 };
            const num = parseFloat(v.Valor);
            if (!isNaN(num)) { respCalif[v.RespuestaId][key].suma += num; respCalif[v.RespuestaId][key].count++; }
          }
          const matCalifs = {};
          for (const [rid, secs] of Object.entries(respCalif)) {
            const mat = respToMat2[Number(rid)];
            if (!mat) continue;
            const secArr = Object.values(secs).filter(s => s.count > 0);
            if (!secArr.length) continue;
            const calif = Math.round(secArr.reduce((sum, s) => sum + s.suma, 0) / secArr.length);
            if (!matCalifs[mat]) matCalifs[mat] = [];
            matCalifs[mat].push(calif);
          }
          // Apply eval risk to existing alertas and create new ones
          const alertaMap = {};
          for (const a of alertas) alertaMap[a.matricula] = a;
          for (const al of alumnosRes.recordset) {
            const mat = al.Matricula;
            const califs = matCalifs[mat];
            const promEval = califs && califs.length ? Math.round(califs.reduce((s, c) => s + c, 0) / califs.length) : null;
            let alerta = alertaMap[mat];
            if (promEval != null && promEval < 80) {
              if (!alerta) {
                const egreso = new Date(al.FechaEgreso);
                const semActual = Math.max(1, Math.floor((now - egreso) / 86400000 / 7) + 1);
                alerta = { matricula: mat, nombre: al.Nombre, generacion: al.Generacion,
                  perfil: al.Perfil, empresa: al.Empresa, etapa: al.Estatus || '',
                  semanaActual: semActual, totalSemanasOPT: semOPTMap[mat] || 9, riesgo: 0, nivelRiesgo: '', flags: [],
                  totalEvaluaciones: 0, encuestasCompletadas: 0, encuestasTotales: 0 };
                alertas.push(alerta);
                alertaMap[mat] = alerta;
              }
              if (promEval < 60) {
                alerta.flags.push({ tipo: 'evaluacion', nivel: 'alto', mensaje: `Promedio evaluaciones semanales: ${promEval}%` });
                alerta.riesgo += 20;
              } else {
                alerta.flags.push({ tipo: 'evaluacion', nivel: 'medio', mensaje: `Promedio evaluaciones semanales: ${promEval}%` });
                alerta.riesgo += 10;
              }
            }
            if (promEval == null) {
              const egreso = new Date(al.FechaEgreso);
              const semActual = Math.max(1, Math.floor((now - egreso) / 86400000 / 7) + 1);
              if (semActual >= 3) {
                if (!alerta) {
                  alerta = { matricula: mat, nombre: al.Nombre, generacion: al.Generacion,
                    perfil: al.Perfil, empresa: al.Empresa, etapa: al.Estatus || '',
                    semanaActual: semActual, totalSemanasOPT: semOPTMap[mat] || 9, riesgo: 0, nivelRiesgo: '', flags: [],
                    totalEvaluaciones: 0, encuestasCompletadas: 0, encuestasTotales: 0 };
                  alertas.push(alerta);
                  alertaMap[mat] = alerta;
                }
                alerta.flags.push({ tipo: 'evaluacion', nivel: 'medio', mensaje: 'Sin evaluaciones semanales registradas' });
                alerta.riesgo += 10;
              }
            }
          }
        }
      }
    } catch (e) { console.log('Warn: alertas eval load failed:', e.message); }

    // 2b. Km/Hrs progress vs expected
    try {
      if (poolUDAT) {
        const matList = allMats.map(m => `'${m.replace(/'/g, "''")}'`).join(',');
        const opRes = await poolUDAT.request().query(`
          SELECT OperadorId, Matricula FROM dbo.Operador WHERE Matricula IN (${matList}) AND Eliminado = 0`);
        const matToOpId = {};
        for (const r of opRes.recordset) matToOpId[r.Matricula] = r.OperadorId;
        const opIds = Object.values(matToOpId);
        if (opIds.length > 0) {
          const practRes = await poolUDAT.request().query(`
            SELECT t.OperadorId, t.TotalKm, t.TotalMin, r.EmpresaId, r.NombreUnidadNegocio AS UN, r.UnidadOperativa AS UO
            FROM (
              SELECT OperadorId, SUM(ISNULL(KilometrajeFinal,0)-ISNULL(KilometrajeInicial,0)) AS TotalKm,
                SUM(DATEDIFF(MINUTE,FechaHoraInicio,FechaHoraFin)) AS TotalMin, MAX(PracticaTractorOPTId) AS LastId
              FROM dbo.PracticaTractorOPT WHERE OperadorId IN (${opIds.join(',')}) AND (Eliminado=0 OR Eliminado IS NULL)
              GROUP BY OperadorId
            ) t INNER JOIN dbo.PracticaTractorOPT r ON r.PracticaTractorOPTId=t.LastId`);
          const opIdToData = {};
          for (const r of practRes.recordset) opIdToData[r.OperadorId] = r;

          const alertaMap2 = {};
          for (const a of alertas) alertaMap2[a.matricula] = a;

          for (const al of alumnosRes.recordset) {
            const mat = al.Matricula;
            const opId = matToOpId[mat];
            const d = opId ? opIdToData[opId] : null;
            if (!d) continue;
            const totalKm = Math.max(0, d.TotalKm || 0);
            const totalHrs = Math.round(Math.max(0, d.TotalMin || 0) / 60 * 10) / 10;
            const empStr = al.Empresa;
            const meta = findMeta(d.EmpresaId, d.UN, d.UO);
            const metaKm = meta ? meta.metaKm : (empStr === 'LARMEX' ? 16200 : null);
            const metaHrs = meta ? meta.metaHrs : (empStr === 'LARMEX' ? 240 : null);
            if (!metaKm) continue;
            const pctKm = Math.round(totalKm / metaKm * 100);
            const pctHrs = Math.round(totalHrs / metaHrs * 100);
            const egreso = new Date(al.FechaEgreso);
            const semActual = Math.max(1, Math.floor((now - egreso) / 86400000 / 7) + 1);
            let alerta = alertaMap2[mat];
            const semOPT = semOPTMap[mat] || 9;
            const expectedPct = Math.min(100, Math.round(semActual / semOPT * 100));
            const makeAlerta = () => ({ matricula: mat, nombre: al.Nombre, generacion: al.Generacion,
              perfil: al.Perfil, empresa: al.Empresa, etapa: al.Estatus || '',
              semanaActual: semActual, totalSemanasOPT: semOPT, riesgo: 0, nivelRiesgo: '', flags: [],
              totalEvaluaciones: 0, encuestasCompletadas: 0, encuestasTotales: 0 });
            const ensureAlerta = () => { if (!alerta) { alerta = makeAlerta(); alertas.push(alerta); alertaMap2[mat] = alerta; } };
            if (pctKm < expectedPct * 0.5) {
              ensureAlerta();
              alerta.flags.push({ tipo: 'km', nivel: 'alto', mensaje: `Km: ${pctKm}% vs ${expectedPct}% esperado (${totalKm.toLocaleString()} / ${metaKm.toLocaleString()})` });
              alerta.riesgo += 15;
            } else if (pctKm < expectedPct * 0.75) {
              ensureAlerta();
              alerta.flags.push({ tipo: 'km', nivel: 'medio', mensaje: `Km: ${pctKm}% vs ${expectedPct}% esperado` });
              alerta.riesgo += 8;
            }
            if (pctHrs < expectedPct * 0.5) {
              ensureAlerta();
              alerta.flags.push({ tipo: 'hrs', nivel: 'alto', mensaje: `Hrs: ${pctHrs}% vs ${expectedPct}% esperado (${totalHrs} / ${metaHrs})` });
              alerta.riesgo += 15;
            } else if (pctHrs < expectedPct * 0.75) {
              ensureAlerta();
              alerta.flags.push({ tipo: 'hrs', nivel: 'medio', mensaje: `Hrs: ${pctHrs}% vs ${expectedPct}% esperado` });
              alerta.riesgo += 8;
            }
          }
        }
      }
    } catch (e) { console.log('Warn: alertas km/hrs load failed:', e.message); }

    // Finalize riesgo levels
    for (const a of alertas) {
      a.riesgo = Math.min(100, a.riesgo);
      a.nivelRiesgo = a.riesgo >= 50 ? 'alto' : a.riesgo >= 25 ? 'medio' : 'bajo';
    }
    alertas.sort((a, b) => b.riesgo - a.riesgo);
    res.json(alertas);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Seguimiento OPT — Prácticas Km/Hrs ─────────────────────────────────
const METAS_KM_HRS = [
  { empresa: 'ALA', un: 'INTERNACIONAL', uo: 'Cruces', metaKm: 1000, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERNACIONAL', uo: 'Ruta Corta', metaKm: 8000, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERNACIONAL', uo: 'Import Export', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Nuevo Laredo', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Derramadero', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Monterrey', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM SLP', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Toluca', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Queretaro', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'INTERMODAL', uo: 'IM Celaya', metaKm: 8500, metaHrs: 96 },
  { empresa: 'ALA', un: 'AUTOMOTRIZ', uo: 'Toyota Tijuana', metaKm: 3200, metaHrs: 96 },
  { empresa: 'ALA', un: 'AUTOMOTRIZ', uo: 'Toyota Celaya', metaKm: 3200, metaHrs: 96 },
  { empresa: 'ALA', un: 'AUTOMOTRIZ', uo: 'Toyota SLP', metaKm: 3200, metaHrs: 96 },
  { empresa: 'ALA', un: 'AUTOMOTRIZ', uo: 'Operaciones Celaya', metaKm: 3200, metaHrs: 96 },
  { empresa: 'ALA', un: 'AUTOMOTRIZ', uo: 'Cuentas Nacionales', metaKm: 3200, metaHrs: 96 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC 5', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC 6', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC 7', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC RL', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC SWI', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'ACEROS SWI', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC RC', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'NACIONAL', uo: 'NAC SWI (QRO)', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'IMPORT-EXPORT', uo: 'I/E RC', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'IMPORT-EXPORT', uo: 'I/E RL', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'IMPORT-EXPORT', uo: 'I/E BAJIO', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'INTERMODAL', uo: 'IM RC', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'INTERMODAL', uo: 'IM SWI', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'INTERMODAL', uo: 'IM 6', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'GM', uo: 'GM SLP FORANEO', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'GM', uo: 'GM SLP LOCAL', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'GM', uo: 'GM SALTILLO', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'FORD', uo: 'FORD INT NTE', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'FORD', uo: 'FORD SUR', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'FORD', uo: 'HERMOSILLO', metaKm: 16200, metaHrs: 240 },
  { empresa: 'LARMEX', un: 'FORD', uo: 'CHIHUAHUA', metaKm: 16200, metaHrs: 240 },
];

const normalize = s => (s || '').toUpperCase().trim().normalize('NFD').replace(/[̀-ͯ]/g, '');

const UO_ALIASES = {
  'ALA|INTERMODAL|INTERMODAL MONTERREY': 'IM Monterrey',
  'ALA|INTERMODAL|INTERMODAL NVO LAREDO': 'IM Nuevo Laredo',
  'ALA|CELAYA|OPERACION CELAYA': 'Operaciones Celaya',
  'ALA|CUENTAS NACIONALES|CUENTAS NACIONALES 1': 'Cuentas Nacionales',
  'ALA|IMPORT EXPORT|IMPORT EXPORT LAREDO': 'Import Export',
  'ALA|IMPORT EXPORT|IE RUTA LARGA': 'Import Export',
  'ALA|IMPORT EXPORT|IE RUTA SLP': 'Import Export',
  'ALA|IMPORT EXPORT|IE CONDUCTORES': 'Import Export',
  'ALA|RUTA CORTA|RUTA CORTA': 'Ruta Corta',
  'ALA|TOYOTA|OPERACION TOYOTA': 'Toyota SLP',
  'ALA|ALASA|ALA': 'Import Export',
  'LARMEX|FORD SUR|CUAUTITLAN LOCAL': 'FORD SUR',
  'LARMEX|FORD SUR|FORD VARIOS': 'FORD SUR',
  'LARMEX|IMPORT/EXPORT|I/E RUTA LARGA': 'I/E RL',
  'LARMEX|IMPORT/EXPORT|GERENCIA IMP/EXP': 'I/E RL',
  'LARMEX|IMPORT-EXPORT|I/E RUTA CORTA': 'I/E RC',
  'LARMEX|ACEROS|ACEROS RUTA CORTA': 'ACEROS SWI',
  'LARMEX|LARMEX|LARMEX': 'NAC SWI',
  'LARMEX|GM SILAO|SILAO LOCAL': 'GM SLP LOCAL',
  'LARMEX|GM SILAO|COMPLEMENTARIAS GM SILAO': 'GM SLP LOCAL',
  'LARMEX|NACIONAL|NAC QUERETARO': 'NAC SWI (QRO)',
  'LARMEX|ODC SLP|ODC S.L.P SUR': 'NAC SWI',
};

const UN_ALIASES = {
  'ALA|CELAYA': 'AUTOMOTRIZ',
  'ALA|CUENTAS NACIONALES': 'AUTOMOTRIZ',
  'ALA|IMPORT EXPORT': 'INTERNACIONAL',
  'ALA|RUTA CORTA': 'INTERNACIONAL',
  'ALA|TOYOTA': 'AUTOMOTRIZ',
  'ALA|ALASA': 'INTERNACIONAL',
  'ALA|INTERMODAL': 'INTERMODAL',
  'LARMEX|FORD SUR': 'FORD',
  'LARMEX|IMPORT/EXPORT': 'IMPORT-EXPORT',
  'LARMEX|ACEROS': 'NACIONAL',
  'LARMEX|LARMEX': 'NACIONAL',
  'LARMEX|GM SILAO': 'GM',
  'LARMEX|ODC SLP': 'NACIONAL',
};

function findMeta(empresaId, un, uo) {
  const empresa = empresaId === 1 ? 'ALA' : empresaId === 10 ? 'LARMEX' : null;
  if (!empresa) return null;
  let unN = normalize(un), uoN = normalize(uo);
  if (!unN && !uoN) return null;

  const uoAlias = UO_ALIASES[`${empresa}|${unN}|${uoN}`];
  if (uoAlias) uoN = normalize(uoAlias);
  const unAlias = UN_ALIASES[`${empresa}|${unN}`];
  if (unAlias) unN = normalize(unAlias);

  return METAS_KM_HRS.find(m =>
    m.empresa === empresa && normalize(m.un) === unN && normalize(m.uo) === uoN
  ) || null;
}

app.get('/api/seguimiento-opt/:matricula/practicas', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const matricula = decodeURIComponent(req.params.matricula);

    const opRes = await poolUDAT.request()
      .input('mat', sql.NVarChar(50), matricula)
      .query(`SELECT OperadorId FROM dbo.Operador WHERE Matricula = @mat AND Eliminado = 0`);
    if (!opRes.recordset.length) return res.json({ registros: 0, totalKm: 0, totalHrs: 0, semanas: [], meta: null });

    const operadorId = opRes.recordset[0].OperadorId;

    const result = await poolUDAT.request()
      .input('opId', sql.Int, operadorId)
      .query(`
        SELECT Semana, EmpresaId, NombreUnidadNegocio, UnidadOperativa,
               ISNULL(KilometrajeFinal,0) - ISNULL(KilometrajeInicial,0) AS Km,
               DATEDIFF(MINUTE, FechaHoraInicio, FechaHoraFin) AS Minutos,
               FechaHoraInicio, FechaHoraFin, OperadorTutorId,
               GerenteUnidadNegocio, LiderUnidadOperativa
        FROM dbo.PracticaTractorOPT
        WHERE OperadorId = @opId AND (Eliminado = 0 OR Eliminado IS NULL)
        ORDER BY Semana, FechaHoraInicio`);

    if (!result.recordset.length) return res.json({ registros: 0, totalKm: 0, totalHrs: 0, semanas: [], meta: null });

    let totalKm = 0, totalMin = 0;
    const semanaMap = {};
    let empresaId = null, unNombre = null, uoNombre = null;

    for (const r of result.recordset) {
      const km = Math.max(0, r.Km || 0);
      const min = Math.max(0, r.Minutos || 0);
      totalKm += km;
      totalMin += min;
      if (!empresaId && r.EmpresaId) { empresaId = r.EmpresaId; unNombre = r.NombreUnidadNegocio; uoNombre = r.UnidadOperativa; }

      if (!semanaMap[r.Semana]) semanaMap[r.Semana] = { semana: r.Semana, km: 0, minutos: 0, viajes: 0 };
      semanaMap[r.Semana].km += km;
      semanaMap[r.Semana].minutos += min;
      semanaMap[r.Semana].viajes++;
    }

    const semanas = Object.values(semanaMap).sort((a, b) => a.semana - b.semana)
      .map(s => ({ ...s, horas: Math.round(s.minutos / 60 * 10) / 10 }));

    const meta = findMeta(empresaId, unNombre, uoNombre);
    const totalHrs = Math.round(totalMin / 60 * 10) / 10;
    const empresa = empresaId === 1 ? 'ALA' : empresaId === 10 ? 'LARMEX' : 'Otro';

    res.json({
      registros: result.recordset.length,
      empresa, unidadNegocio: unNombre, unidadOperativa: uoNombre,
      totalKm, totalHrs,
      meta: meta ? { km: meta.metaKm, hrs: meta.metaHrs } : null,
      pctKm: meta ? Math.round(totalKm / meta.metaKm * 100) : null,
      pctHrs: meta ? Math.round(totalHrs / meta.metaHrs * 100) : null,
      semanas,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/public/solicitud-vehiculo', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    if (!d.Solicitante || !d.Destino || !d.FechaSalidaEstimada)
      return res.status(400).json({ error: 'Faltan campos obligatorios: Solicitante, Destino, FechaSalidaEstimada' });
    const r = await pool.request()
      .input('VehiculoId',          sql.Int,            d.VehiculoId ? Number(d.VehiculoId) : null)
      .input('Solicitante',         sql.NVarChar(200),  d.Solicitante)
      .input('Destino',             sql.NVarChar(300),  d.Destino            || null)
      .input('Motivo',              sql.NVarChar(500),  d.Motivo             || null)
      .input('FechaSalidaEstimada', sql.Date,           d.FechaSalidaEstimada|| null)
      .input('HoraSalidaEstimada',  sql.NVarChar(10),   d.HoraSalidaEstimada || null)
      .input('Pasajeros',           sql.Int,            d.Pasajeros ? Number(d.Pasajeros) : null)
      .input('Observaciones',       sql.NVarChar(4000), d.Observaciones      || null)
      .input('FotoSalidaFrontal',    sql.NVarChar(500), d.FotoSalidaFrontal    || null)
      .input('FotoSalidaTrasero',    sql.NVarChar(500), d.FotoSalidaTrasero    || null)
      .input('FotoSalidaLateralIzq', sql.NVarChar(500), d.FotoSalidaLateralIzq || null)
      .input('FotoSalidaLateralDer', sql.NVarChar(500), d.FotoSalidaLateralDer || null)
      .query(`INSERT INTO OrdenesVehiculo
        (VehiculoId,Solicitante,Destino,Motivo,FechaSalidaEstimada,HoraSalidaEstimada,Pasajeros,Observaciones,
         FotoSalidaFrontal,FotoSalidaTrasero,FotoSalidaLateralIzq,FotoSalidaLateralDer)
        VALUES (@VehiculoId,@Solicitante,@Destino,@Motivo,@FechaSalidaEstimada,@HoraSalidaEstimada,@Pasajeros,@Observaciones,
         @FotoSalidaFrontal,@FotoSalidaTrasero,@FotoSalidaLateralIzq,@FotoSalidaLateralDer);
        SELECT SCOPE_IDENTITY() AS id`);
    const ordenId = r.recordset[0].id;
    const folio   = generateSegFolio('SV', ordenId);
    await pool.request().input('id', sql.Int, ordenId).input('Folio', sql.NVarChar(50), folio)
      .query('UPDATE OrdenesVehiculo SET Folio=@Folio WHERE OrdenVehiculoId=@id');
    if (Array.isArray(d.Alumnos) && d.Alumnos.length) {
      for (const a of d.Alumnos) {
        await pool.request()
          .input('oid', sql.Int, ordenId)
          .input('OperadorId', sql.Int, a.OperadorId || null)
          .input('Matricula', sql.NVarChar(50), a.Matricula || null)
          .input('Nombre', sql.NVarChar(300), a.Nombre || null)
          .query('INSERT INTO OrdenesVehiculoAlumnos (OrdenVehiculoId,OperadorId,Matricula,Nombre) VALUES (@oid,@OperadorId,@Matricula,@Nombre)');
      }
    }
    res.json({ ok: true, ordenId, folio });
    ;(async () => {
      try {
        let vehiculoNombre = 'No especificado';
        if (d.VehiculoId) {
          const vr = await pool.request().input('vid', sql.Int, Number(d.VehiculoId))
            .query("SELECT Marca+' '+Modelo+' ('+Placa+')' AS N FROM Vehiculos WHERE VehiculoId=@vid");
          if (vr.recordset.length) vehiculoNombre = vr.recordset[0].N;
        }
        const encargados = await getEmailsPorRoles(['encargado_vehiculos', 'mentor_lider']);
        console.log(`📧 Solicitud vehículo (pública) ${folio}: ${encargados.length} destinatarios → ${JSON.stringify(encargados)}`);
        if (encargados.length)
          sendMail(encargados, `Nueva Solicitud de Vehículo — ${folio}`,
            emailSolicitudVehiculo(folio, vehiculoNombre, d.Destino, d.Motivo, d.FechaSalidaEstimada, d.HoraSalidaEstimada, d.Solicitante));
      } catch (e) { console.log('Email solicitud vehículo pública:', e.message); }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Registro público de visitas ───────────────────────────────────────────────
app.post('/api/public/registrar-visita', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = req.body;
    if (!d.NombreVisitante?.trim()) return res.status(400).json({ error: 'El nombre del visitante es obligatorio' });
    // Detectar columnas en el momento si startup no lo hizo
    if (!visitasCols.size) {
      try {
        const cr = await pool.request().query(`SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.VisitasSeguridad')`);
        if (cr.recordset.length) visitasCols = new Set(cr.recordset.map(r => r.name));
      } catch {}
    }
    const knownCols = visitasCols.size ? visitasCols : new Set(['NombreVisitante','Empresa','Documento','TipoVisita','AQuienVisita','Motivo']);
    const req2  = pool.request();
    const names = [];
    const vals  = [];
    const add = (col, type, val) => {
      if (knownCols.has(col)) { req2.input(col, type, val); names.push(col); vals.push(`@${col}`); }
    };
    add('NombreVisitante', sql.NVarChar(300), d.NombreVisitante.trim());
    add('Empresa',         sql.NVarChar(200), d.Empresa      || null);
    add('Documento',       sql.NVarChar(100), d.Documento    || null);
    add('TipoVisita',      sql.NVarChar(50),  d.TipoVisita   || 'general');
    add('AQuienVisita',    sql.NVarChar(300), d.AQuienVisita || null);
    add('Motivo',          sql.NVarChar(500), d.Motivo       || null);
    add('HoraEntrada',     sql.DateTime2,     new Date());
    add('Guardia',         sql.NVarChar(200), 'Autoregistro');
    const r = await req2.query(
      `INSERT INTO dbo.VisitasSeguridad (${names.join(',')}) VALUES (${vals.join(',')});
       SELECT SCOPE_IDENTITY() AS id`
    );
    const visitaId = r.recordset[0].id;
    const folio    = generateSegFolio('VIS', visitaId);
    try {
      await pool.request()
        .input('Folio', sql.NVarChar(50), folio)
        .input('id',    sql.Int,          visitaId)
        .query(`UPDATE dbo.VisitasSeguridad SET Folio=@Folio WHERE ${visitasPK}=@id`);
    } catch {}
    res.json({ ok: true, folio });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Diagnóstico email ─────────────────────────────────────────────────────────
app.get('/api/debug/test-email', async (req, res) => {
  if (!GMAIL_USER || !GMAIL_APP_PASS) return res.json({ ok: false, error: 'GMAIL_USER/GMAIL_APP_PASS no configurado' });
  const dest = req.query.to || "brandon.rodriguez@udat.com.mx";
  try {
    await mailTransporter.sendMail({ from: `"Sistema UDAT" <${GMAIL_USER}>`, to: dest, subject: 'Test Gmail — Sistema UDAT', html: '<p>Correo de prueba via Gmail SMTP.</p>' });
    res.json({ ok: true, message: `Email enviado a ${dest}` });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  }
});

// ── Diagnóstico schema tablas seguridad ───────────────────────────────────────
app.get('/api/debug/schema/:tabla', async (req, res) => {
  try {
    if (!pool) return res.status(503).json({ error: 'Sin conexión BD' });
    const t = req.params.tabla.replace(/[^a-zA-Z0-9_]/g, '') || 'VisitasSeguridad';
    const r = await pool.request().query(`
      SELECT c.name, TYPE_NAME(c.system_type_id) AS tipo, c.is_nullable, c.is_identity
      FROM sys.columns c
      WHERE c.object_id = OBJECT_ID('dbo.${t}')
      ORDER BY c.column_id
    `);
    res.json({ tabla: t, columnas: r.recordset, visitasColsCache: [...visitasCols] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── REPORTES ────────────────────────────────────────────────────────────────
function parseDateFilter(val) { return val ? new Date(val) : null; }

app.get('/api/reportes/ordenes-compra', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin','autorizador1','autorizador2'].includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permisos' });

    const { desde, hasta } = req.query;
    const r = await pool.request()
      .input('desde', sql.Date, parseDateFilter(desde))
      .input('hasta', sql.Date, parseDateFilter(hasta))
      .query(`
        SELECT
          oc.Folio,
          p.Nombre  AS Proveedor,
          oc.Tipo,
          un.Nombre AS UnidadNegocio,
          oc.Destino,
          oc.Creador,
          CONVERT(varchar(10), oc.Fecha, 23) AS Fecha,
          oc.Subtotal,
          oc.Iva,
          oc.Total,
          CASE
            WHEN oc.Rechazado=1 THEN 'Rechazada'
            WHEN (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a WHERE a.OrdenCompraId=oc.OrdenCompraId AND a.Aprobado=1)
               = (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a WHERE a.OrdenCompraId=oc.OrdenCompraId)
               AND (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a WHERE a.OrdenCompraId=oc.OrdenCompraId) > 0
              THEN 'Aprobada'
            WHEN (SELECT COUNT(*) FROM OrdenesCompraAprobaciones a WHERE a.OrdenCompraId=oc.OrdenCompraId AND a.Aprobado=1) > 0
              THEN 'En proceso'
            ELSE 'Pendiente'
          END AS Estado,
          oc.Observaciones
        FROM OrdenesCompra oc
        INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
        INNER JOIN UnidadesNegocio un ON oc.UnidadNegocioId=un.UnidadNegocioId
        WHERE oc.Activo=1
          AND (@desde IS NULL OR CAST(oc.Fecha AS date) >= @desde)
          AND (@hasta IS NULL OR CAST(oc.Fecha AS date) <= @hasta)
        ORDER BY oc.OrdenCompraId DESC
      `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/reportes/solicitudes-fondos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin','autorizador1','autorizador2'].includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permisos' });

    const { desde, hasta } = req.query;
    const r = await pool.request()
      .input('desde', sql.Date, parseDateFilter(desde))
      .input('hasta', sql.Date, parseDateFilter(hasta))
      .query(`
        SELECT
          sf.Folio,
          oc.Folio  AS FolioOC,
          p.Nombre  AS Proveedor,
          sf.Monto,
          sf.Concepto,
          sf.FormaPago,
          sf.Moneda,
          sf.EntregarA,
          sf.CreadoPor,
          CONVERT(varchar(10), sf.FechaCreacion, 23) AS FechaCreacion,
          sf.Estado,
          sf.AprobadoPor1,
          CONVERT(varchar(10), sf.FechaAprobacion1, 23) AS FechaAprobacion1
        FROM SolicitudesFondos sf
        INNER JOIN OrdenesCompra oc ON sf.OrdenCompraId=oc.OrdenCompraId
        INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
        WHERE (@desde IS NULL OR CAST(sf.FechaCreacion AS date) >= @desde)
          AND (@hasta IS NULL OR CAST(sf.FechaCreacion AS date) <= @hasta)
        ORDER BY sf.SolicitudId DESC
      `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/reportes/evaluaciones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin','autorizador1','autorizador2'].includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permisos' });

    const { desde, hasta } = req.query;
    const r = await pool.request()
      .input('desde', sql.Date, parseDateFilter(desde))
      .input('hasta', sql.Date, parseDateFilter(hasta))
      .query(`
        SELECT
          oc.Folio  AS FolioOC,
          p.Nombre  AS Proveedor,
          ev.Tipo,
          ev.Departamento,
          ev.PuntajeCalidad,
          ev.PuntajeTiempos,
          ev.PuntajeCantidad,
          ev.PuntajePosventa,
          ev.PuntajeTotal,
          ev.Observaciones,
          ev.Evaluador,
          CONVERT(varchar(10), ev.FechaEvaluacion, 23) AS FechaEvaluacion
        FROM EvaluacionesProveedor ev
        INNER JOIN OrdenesCompra oc ON ev.OrdenCompraId=oc.OrdenCompraId
        INNER JOIN Proveedores p ON oc.ProveedorId=p.ProveedorId
        WHERE (@desde IS NULL OR CAST(ev.FechaEvaluacion AS date) >= @desde)
          AND (@hasta IS NULL OR CAST(ev.FechaEvaluacion AS date) <= @hasta)
        ORDER BY ev.EvaluacionId DESC
      `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── MÓDULO PROVEEDORES — REGISTRO CON FLUJO DE AUTORIZACIÓN ─────────────────
const SP_ROLES_AUTH = ['admin', 'autorizador1'];

function spBody(b) {
  return {
    FechaRegistro:   b.FechaRegistro   || null,
    CondicionesPago: b.CondicionesPago || null,
    RazonSocial:     b.RazonSocial     || null,
    RFC:             b.RFC             || null,
    Calle:           b.Calle           || null,
    Colonia:         b.Colonia         || null,
    Ciudad:          b.Ciudad          || null,
    EstadoDir:       b.EstadoDir       || null,
    CodigoPostal:    b.CodigoPostal    || null,
    ProductoServicio:b.ProductoServicio|| null,
    TipoPersona:     b.TipoPersona     || 'moral',
    GerenteNombre:   b.GerenteNombre   || null,
    GerenteTelefono: b.GerenteTelefono || null,
    GerenteFax:      b.GerenteFax      || null,
    GerenteEmail:    b.GerenteEmail    || null,
    CxCNombre:       b.CxCNombre       || null,
    CxCTelefono:     b.CxCTelefono     || null,
    CxCFax:          b.CxCFax          || null,
    CxCEmail:        b.CxCEmail        || null,
    Banco:           b.Banco           || null,
    Clabe:           b.Clabe           || null,
    NoCuenta:        b.NoCuenta        || null,
    Moneda:          b.Moneda          || null,
    Referencia:      b.Referencia      || null,
  };
}

// Listar solicitudes
app.get('/api/solicitudes-proveedor', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const esAuth = SP_ROLES_AUTH.includes(req.usuario.rol);
    let query = `SELECT SolicitudId, Estado, CreadoPor, FechaCreacion, AprobadoPor,
                        FechaResolucion, RazonSocial, RFC, TipoPersona, ProveedorId
                 FROM dbo.SolicitudesProveedor`;
    if (!esAuth) query += ` WHERE CreadoPor = @nombre`;
    query += ' ORDER BY SolicitudId DESC';
    const r = pool.request();
    if (!esAuth) r.input('nombre', sql.NVarChar(150), req.usuario.nombre);
    const result = await r.query(query);
    res.json(result.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Crear solicitud (borrador)
app.post('/api/solicitudes-proveedor', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const d = spBody(req.body);
    const r = await pool.request()
      .input('creadoPor', sql.NVarChar(150), req.usuario.nombre)
      .input('FechaRegistro',    sql.Date,          d.FechaRegistro ? new Date(d.FechaRegistro) : null)
      .input('CondicionesPago',  sql.NVarChar(200),  d.CondicionesPago)
      .input('RazonSocial',      sql.NVarChar(300),  d.RazonSocial)
      .input('RFC',              sql.NVarChar(20),   d.RFC)
      .input('Calle',            sql.NVarChar(300),  d.Calle)
      .input('Colonia',          sql.NVarChar(200),  d.Colonia)
      .input('Ciudad',           sql.NVarChar(100),  d.Ciudad)
      .input('EstadoDir',        sql.NVarChar(100),  d.EstadoDir)
      .input('CodigoPostal',     sql.NVarChar(10),   d.CodigoPostal)
      .input('ProductoServicio', sql.NVarChar(500),  d.ProductoServicio)
      .input('TipoPersona',      sql.NVarChar(10),   d.TipoPersona)
      .input('GerenteNombre',    sql.NVarChar(200),  d.GerenteNombre)
      .input('GerenteTelefono',  sql.NVarChar(50),   d.GerenteTelefono)
      .input('GerenteFax',       sql.NVarChar(50),   d.GerenteFax)
      .input('GerenteEmail',     sql.NVarChar(200),  d.GerenteEmail)
      .input('CxCNombre',        sql.NVarChar(200),  d.CxCNombre)
      .input('CxCTelefono',      sql.NVarChar(50),   d.CxCTelefono)
      .input('CxCFax',           sql.NVarChar(50),   d.CxCFax)
      .input('CxCEmail',         sql.NVarChar(200),  d.CxCEmail)
      .input('Banco',            sql.NVarChar(200),  d.Banco)
      .input('Clabe',            sql.NVarChar(50),   d.Clabe)
      .input('NoCuenta',         sql.NVarChar(50),   d.NoCuenta)
      .input('Moneda',           sql.NVarChar(20),   d.Moneda)
      .input('Referencia',       sql.NVarChar(200),  d.Referencia)
      .query(`INSERT INTO dbo.SolicitudesProveedor
        (Estado,CreadoPor,FechaRegistro,CondicionesPago,RazonSocial,RFC,Calle,Colonia,Ciudad,EstadoDir,CodigoPostal,
         ProductoServicio,TipoPersona,GerenteNombre,GerenteTelefono,GerenteFax,GerenteEmail,
         CxCNombre,CxCTelefono,CxCFax,CxCEmail,Banco,Clabe,NoCuenta,Moneda,Referencia)
        OUTPUT inserted.SolicitudId
        VALUES('borrador',@creadoPor,@FechaRegistro,@CondicionesPago,@RazonSocial,@RFC,@Calle,@Colonia,@Ciudad,@EstadoDir,@CodigoPostal,
               @ProductoServicio,@TipoPersona,@GerenteNombre,@GerenteTelefono,@GerenteFax,@GerenteEmail,
               @CxCNombre,@CxCTelefono,@CxCFax,@CxCEmail,@Banco,@Clabe,@NoCuenta,@Moneda,@Referencia)`);
    res.json({ solicitudId: r.recordset[0].SolicitudId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Obtener una solicitud con docs
app.get('/api/solicitudes-proveedor/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const [sp, docs] = await Promise.all([
      pool.request().input('id', sql.Int, id)
        .query('SELECT * FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id'),
      pool.request().input('id', sql.Int, id)
        .query('SELECT DocumentoId,TipoDocumento,Nombre,FechaSubida FROM dbo.SolicitudesProveedorDocumentos WHERE SolicitudId=@id ORDER BY DocumentoId'),
    ]);
    if (!sp.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const row = sp.recordset[0];
    const esAuth = SP_ROLES_AUTH.includes(req.usuario.rol);
    if (!esAuth && row.CreadoPor !== req.usuario.nombre)
      return res.status(403).json({ error: 'Sin permisos' });
    res.json({ ...row, documentos: docs.recordset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Actualizar solicitud (solo borrador y solo el creador)
app.put('/api/solicitudes-proveedor/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const check = await pool.request().input('id', sql.Int, id)
      .query('SELECT Estado, CreadoPor FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    if (!check.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const row = check.recordset[0];
    const esAuth = SP_ROLES_AUTH.includes(req.usuario.rol);
    if (!esAuth && row.CreadoPor !== req.usuario.nombre) return res.status(403).json({ error: 'Sin permisos' });
    if (row.Estado !== 'borrador') return res.status(400).json({ error: 'Solo se puede editar en estado borrador' });
    const d = spBody(req.body);
    await pool.request()
      .input('id', sql.Int, id)
      .input('FechaRegistro',    sql.Date,          d.FechaRegistro ? new Date(d.FechaRegistro) : null)
      .input('CondicionesPago',  sql.NVarChar(200),  d.CondicionesPago)
      .input('RazonSocial',      sql.NVarChar(300),  d.RazonSocial)
      .input('RFC',              sql.NVarChar(20),   d.RFC)
      .input('Calle',            sql.NVarChar(300),  d.Calle)
      .input('Colonia',          sql.NVarChar(200),  d.Colonia)
      .input('Ciudad',           sql.NVarChar(100),  d.Ciudad)
      .input('EstadoDir',        sql.NVarChar(100),  d.EstadoDir)
      .input('CodigoPostal',     sql.NVarChar(10),   d.CodigoPostal)
      .input('ProductoServicio', sql.NVarChar(500),  d.ProductoServicio)
      .input('TipoPersona',      sql.NVarChar(10),   d.TipoPersona)
      .input('GerenteNombre',    sql.NVarChar(200),  d.GerenteNombre)
      .input('GerenteTelefono',  sql.NVarChar(50),   d.GerenteTelefono)
      .input('GerenteFax',       sql.NVarChar(50),   d.GerenteFax)
      .input('GerenteEmail',     sql.NVarChar(200),  d.GerenteEmail)
      .input('CxCNombre',        sql.NVarChar(200),  d.CxCNombre)
      .input('CxCTelefono',      sql.NVarChar(50),   d.CxCTelefono)
      .input('CxCFax',           sql.NVarChar(50),   d.CxCFax)
      .input('CxCEmail',         sql.NVarChar(200),  d.CxCEmail)
      .input('Banco',            sql.NVarChar(200),  d.Banco)
      .input('Clabe',            sql.NVarChar(50),   d.Clabe)
      .input('NoCuenta',         sql.NVarChar(50),   d.NoCuenta)
      .input('Moneda',           sql.NVarChar(20),   d.Moneda)
      .input('Referencia',       sql.NVarChar(200),  d.Referencia)
      .query(`UPDATE dbo.SolicitudesProveedor SET
        FechaRegistro=@FechaRegistro,CondicionesPago=@CondicionesPago,RazonSocial=@RazonSocial,RFC=@RFC,
        Calle=@Calle,Colonia=@Colonia,Ciudad=@Ciudad,EstadoDir=@EstadoDir,CodigoPostal=@CodigoPostal,
        ProductoServicio=@ProductoServicio,TipoPersona=@TipoPersona,
        GerenteNombre=@GerenteNombre,GerenteTelefono=@GerenteTelefono,GerenteFax=@GerenteFax,GerenteEmail=@GerenteEmail,
        CxCNombre=@CxCNombre,CxCTelefono=@CxCTelefono,CxCFax=@CxCFax,CxCEmail=@CxCEmail,
        Banco=@Banco,Clabe=@Clabe,NoCuenta=@NoCuenta,Moneda=@Moneda,Referencia=@Referencia
        WHERE SolicitudId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Enviar a autorización
app.post('/api/solicitudes-proveedor/:id/enviar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const check = await pool.request().input('id', sql.Int, id)
      .query('SELECT Estado, CreadoPor FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    if (!check.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const row = check.recordset[0];
    if (row.CreadoPor !== req.usuario.nombre && !SP_ROLES_AUTH.includes(req.usuario.rol))
      return res.status(403).json({ error: 'Sin permisos' });
    if (row.Estado !== 'borrador') return res.status(400).json({ error: 'Solo borradores pueden enviarse' });
    await pool.request().input('id', sql.Int, id)
      .query("UPDATE dbo.SolicitudesProveedor SET Estado='pendiente' WHERE SolicitudId=@id");
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Aprobar solicitud (crea el proveedor automáticamente)
app.post('/api/solicitudes-proveedor/:id/aprobar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!SP_ROLES_AUTH.includes(req.usuario.rol)) return res.status(403).json({ error: 'Sin permisos' });
    const id = Number(req.params.id);
    const spRes = await pool.request().input('id', sql.Int, id)
      .query('SELECT * FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    if (!spRes.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const sp = spRes.recordset[0];
    if (sp.Estado !== 'pendiente') return res.status(400).json({ error: 'Solo solicitudes pendientes pueden aprobarse' });

    // Crear proveedor en catálogo
    const prov = await pool.request()
      .input('nombre',   sql.NVarChar(300), sp.RazonSocial || 'Sin nombre')
      .input('rfc',      sql.NVarChar(20),  sp.RFC || null)
      .input('correo',   sql.NVarChar(200), sp.GerenteEmail || null)
      .input('telefono', sql.NVarChar(50),  sp.GerenteTelefono || null)
      .input('contacto', sql.NVarChar(200), sp.GerenteNombre || null)
      .query(`INSERT INTO dbo.Proveedores (Nombre,RFC,Correo,Telefono,Contacto,Activo)
              OUTPUT inserted.ProveedorId
              VALUES (@nombre,@rfc,@correo,@telefono,@contacto,1)`);
    const proveedorId = prov.recordset[0].ProveedorId;

    // Marcar solicitud como aprobada
    await pool.request()
      .input('id',          sql.Int,          id)
      .input('aprobadoPor', sql.NVarChar(150), req.usuario.nombre)
      .input('proveedorId', sql.Int,           proveedorId)
      .query(`UPDATE dbo.SolicitudesProveedor
              SET Estado='aprobado', AprobadoPor=@aprobadoPor,
                  FechaResolucion=SYSUTCDATETIME(), ProveedorId=@proveedorId
              WHERE SolicitudId=@id`);
    res.json({ ok: true, proveedorId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Rechazar solicitud
app.post('/api/solicitudes-proveedor/:id/rechazar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!SP_ROLES_AUTH.includes(req.usuario.rol)) return res.status(403).json({ error: 'Sin permisos' });
    const id = Number(req.params.id);
    const { motivo } = req.body;
    const check = await pool.request().input('id', sql.Int, id)
      .query("SELECT Estado FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id");
    if (!check.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    if (check.recordset[0].Estado !== 'pendiente') return res.status(400).json({ error: 'Solo solicitudes pendientes' });
    await pool.request()
      .input('id',          sql.Int,           id)
      .input('aprobadoPor', sql.NVarChar(150),  req.usuario.nombre)
      .input('motivo',      sql.NVarChar(1000), motivo || null)
      .query(`UPDATE dbo.SolicitudesProveedor
              SET Estado='rechazado', AprobadoPor=@aprobadoPor,
                  FechaResolucion=SYSUTCDATETIME(), MotivoRechazo=@motivo
              WHERE SolicitudId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Subir documento
app.post('/api/solicitudes-proveedor/:id/documentos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const { tipoDocumento, archivoBase64, archivoNombre } = req.body;
    if (!archivoBase64 || !archivoNombre) return res.status(400).json({ error: 'Falta archivo' });
    const check = await pool.request().input('id', sql.Int, id)
      .query('SELECT CreadoPor FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    if (!check.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    const esAuth = SP_ROLES_AUTH.includes(req.usuario.rol);
    if (!esAuth && check.recordset[0].CreadoPor !== req.usuario.nombre) return res.status(403).json({ error: 'Sin permisos' });
    const base64Data = archivoBase64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    // Reemplazar si ya existe el mismo tipo
    const existing = await pool.request()
      .input('id', sql.Int, id).input('tipo', sql.NVarChar(100), tipoDocumento || null)
      .query('SELECT DocumentoId FROM dbo.SolicitudesProveedorDocumentos WHERE SolicitudId=@id AND TipoDocumento=@tipo');
    if (existing.recordset.length) {
      await pool.request()
        .input('docId',    sql.Int,          existing.recordset[0].DocumentoId)
        .input('nombre',   sql.NVarChar(500), archivoNombre)
        .input('contenido',sql.VarBinary(sql.MAX), buffer)
        .query('UPDATE dbo.SolicitudesProveedorDocumentos SET Nombre=@nombre,Contenido=@contenido,FechaSubida=SYSUTCDATETIME() WHERE DocumentoId=@docId');
      return res.json({ ok: true, documentoId: existing.recordset[0].DocumentoId });
    }
    const ins = await pool.request()
      .input('id',     sql.Int,          id)
      .input('tipo',   sql.NVarChar(100), tipoDocumento || null)
      .input('nombre', sql.NVarChar(500), archivoNombre)
      .input('contenido', sql.VarBinary(sql.MAX), buffer)
      .query(`INSERT INTO dbo.SolicitudesProveedorDocumentos (SolicitudId,TipoDocumento,Nombre,Contenido)
              OUTPUT inserted.DocumentoId VALUES (@id,@tipo,@nombre,@contenido)`);
    res.json({ ok: true, documentoId: ins.recordset[0].DocumentoId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Descargar documento
app.get('/api/solicitudes-proveedor/:id/documentos/:docId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const docId = Number(req.params.docId);
    const r = await pool.request().input('docId', sql.Int, docId)
      .query('SELECT Nombre, Contenido FROM dbo.SolicitudesProveedorDocumentos WHERE DocumentoId=@docId');
    const row = r.recordset[0];
    if (!row?.Contenido) return res.status(404).json({ error: 'No encontrado' });
    const ext = path.extname(row.Nombre || '').toLowerCase();
    const mimeMap = { '.pdf':'application/pdf','.xml':'application/xml','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png' };
    res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.Nombre || 'documento')}"`);
    res.send(row.Contenido);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Eliminar solicitud (solo admin)
app.delete('/api/solicitudes-proveedor/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin puede eliminar solicitudes' });
    const id = Number(req.params.id);
    const check = await pool.request().input('id', sql.Int, id)
      .query('SELECT SolicitudId FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    if (!check.recordset.length) return res.status(404).json({ error: 'No encontrada' });
    await pool.request().input('id', sql.Int, id)
      .query('DELETE FROM dbo.SolicitudesProveedorDocumentos WHERE SolicitudId=@id');
    await pool.request().input('id', sql.Int, id)
      .query('DELETE FROM dbo.SolicitudesProveedor WHERE SolicitudId=@id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Eliminar documento
app.delete('/api/solicitudes-proveedor/:id/documentos/:docId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request().input('docId', sql.Int, Number(req.params.docId))
      .query('DELETE FROM dbo.SolicitudesProveedorDocumentos WHERE DocumentoId=@docId');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Generaciones (UDAT) ──────────────────────────────────────────────────────
app.get('/api/generaciones', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const result = await poolUDAT.request().query(`
      SELECT GeneracionId, Nombre, FechaInicio
      FROM dbo.Generacion
      ORDER BY Nombre DESC
    `);
    res.json(result.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Grid de asistencia completo ──────────────────────────────────────────────
app.get('/api/asistencia-grid', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const { generacionId } = req.query;
    if (!generacionId) return res.status(400).json({ error: 'generacionId requerido' });

    // 1. Información de la generación (UDAT)
    const genRes = await poolUDAT.request()
      .input('genId', sql.Int, Number(generacionId))
      .query(`SELECT TOP 1 GeneracionId, Nombre, FechaInicio FROM dbo.Generacion WHERE GeneracionId = @genId`);
    if (!genRes.recordset.length) return res.status(404).json({ error: 'Generación no encontrada' });
    const { Nombre, FechaInicio } = genRes.recordset[0];

    // 2. Alumnos de la generación (UDAT)
    const alumnosRes = await poolUDAT.request()
      .input('genId', sql.Int, Number(generacionId))
      .query(`
        WITH AplicacionUnica AS (
          SELECT OperadorId,
                 ROW_NUMBER() OVER (PARTITION BY OperadorId ORDER BY FechaAplicacion DESC) AS rn
          FROM dbo.Aplicacion WHERE GeneracionId = @genId AND (Eliminado = 0 OR Eliminado IS NULL)
        )
        SELECT o.OperadorId, o.Matricula,
          LTRIM(RTRIM(ISNULL(o.Nombre,'') + ' ' + ISNULL(o.ApellidoPaterno,'') + ' ' + ISNULL(o.ApellidoMaterno,''))) AS Nombre,
          ISNULL(emp.Nombre,'') AS Empresa
        FROM dbo.Operador o
        INNER JOIN AplicacionUnica a ON a.OperadorId = o.OperadorId AND a.rn = 1
        LEFT JOIN dbo.Empresa emp ON emp.EmpresaId = o.EmpresaId
        WHERE (o.Eliminado = 0 OR o.Eliminado IS NULL)
          AND o.EstatusId IN (39, 42)
        ORDER BY o.ApellidoPaterno, o.ApellidoMaterno, o.Nombre
      `);

    // 3. Rango de fechas: FechaInicio → hoy
    const inicio = new Date(FechaInicio); inicio.setHours(12, 0, 0, 0);
    const hoy    = new Date();            hoy.setHours(12, 0, 0, 0);
    const fechas = [];
    const cur = new Date(inicio);
    while (cur <= hoy) { fechas.push(cur.toISOString().substring(0, 10)); cur.setDate(cur.getDate() + 1); }
    if (!fechas.length) return res.json({ generacion: Nombre, fechaInicio: inicio.toISOString().substring(0, 10), fechas: [], alumnos: [] });

    // 4. Criterios de horas
    const critRes = await pool.request().query('SELECT Tipo, Horas FROM dbo.CriterioAsistencia');
    const critMap = {};
    for (const c of critRes.recordset) critMap[c.Tipo] = Number(c.Horas);

    // 5. Registros manuales/auto existentes (biUDAT)
    const regRes = await pool.request()
      .input('genId', sql.Int, Number(generacionId))
      .input('fi', sql.Date, inicio.toISOString().substring(0, 10))
      .query(`
        SELECT OperadorId, CONVERT(NVARCHAR(10), Fecha, 120) AS Fecha, Tipo, Horas, EsAutoQR
        FROM dbo.RegistroAsistenciaDiaria
        WHERE GeneracionId = @genId AND Fecha >= @fi
      `);
    const regMap = {};
    for (const r of regRes.recordset) regMap[`${r.OperadorId}_${r.Fecha}`] = r;

    // 6. Registros QR agrupados por matrícula+fecha (biUDAT)
    const qrRes = await pool.request()
      .input('fi', sql.Date, inicio.toISOString().substring(0, 10))
      .query(`
        SELECT Matricula, CONVERT(NVARCHAR(10), CAST(FechaHora AS DATE), 120) AS Fecha
        FROM dbo.RegistroAccesoAlumnos
        WHERE CAST(FechaHora AS DATE) >= @fi
        GROUP BY Matricula, CONVERT(NVARCHAR(10), CAST(FechaHora AS DATE), 120)
      `);
    const qrSet = new Set(qrRes.recordset.map(r => `${r.Matricula}_${r.Fecha}`));

    // 7. Construir grid
    const alumnos = alumnosRes.recordset.map(alumno => {
      let totalHoras = 0, cntA = 0, cntMD = 0, cntF = 0, cntI = 0, cntP = 0, cntB = 0;
      const dias = {};
      for (const fecha of fechas) {
        const key = `${alumno.OperadorId}_${fecha}`;
        let tipo, horas, esManual;
        if (regMap[key]) {
          tipo = regMap[key].Tipo; horas = Number(regMap[key].Horas); esManual = regMap[key].EsAutoQR === false || regMap[key].EsAutoQR === 0;
        } else {
          const dow = new Date(fecha + 'T12:00:00').getDay();
          if (dow === 0) tipo = 'D';
          else if (dow === 6) tipo = 'MD';
          else if (qrSet.has(`${alumno.Matricula}_${fecha}`)) tipo = 'A';
          else tipo = 'F';
          horas = critMap[tipo] ?? 0; esManual = false;
        }
        dias[fecha] = { tipo, horas, esManual };
        if (tipo !== 'D') totalHoras += horas;
        if (tipo === 'A') cntA++;
        else if (tipo === 'MD') cntMD++;
        else if (tipo === 'F') cntF++;
        else if (tipo === 'I') cntI++;
        else if (tipo === 'P') cntP++;
        else if (tipo === 'B') cntB++;
      }
      return { ...alumno, dias, totalHoras, cntA, cntMD, cntF, cntI, cntP, cntB };
    });

    res.json({ generacion: Nombre, fechaInicio: inicio.toISOString().substring(0, 10), fechas, alumnos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/asistencia-grid/guardar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { operadorId, generacionId, matricula, fecha, tipo } = req.body;
    if (!operadorId || !generacionId || !matricula || !fecha || !tipo) return res.status(400).json({ error: 'Faltan campos' });

    const critRes = await pool.request()
      .input('tipo', sql.NVarChar(10), tipo)
      .query('SELECT Horas FROM dbo.CriterioAsistencia WHERE Tipo = @tipo');
    const horas = critRes.recordset[0] ? Number(critRes.recordset[0].Horas) : 0;
    const modificadoPor = req.usuario?.nombre || req.usuario?.correo || null;

    await pool.request()
      .input('OperadorId', sql.Int, Number(operadorId))
      .input('Matricula', sql.NVarChar(100), matricula)
      .input('GeneracionId', sql.Int, Number(generacionId))
      .input('Fecha', sql.Date, fecha)
      .input('Tipo', sql.NVarChar(10), tipo)
      .input('Horas', sql.Decimal(5, 1), horas)
      .input('ModificadoPor', sql.NVarChar(200), modificadoPor)
      .query(`
        MERGE dbo.RegistroAsistenciaDiaria AS tgt
        USING (SELECT @OperadorId AS OperadorId, @Matricula AS Matricula, @GeneracionId AS GeneracionId,
                      @Fecha AS Fecha, @Tipo AS Tipo, @Horas AS Horas, 0 AS EsAutoQR, @ModificadoPor AS Mod) AS src
        ON (tgt.OperadorId = src.OperadorId AND tgt.GeneracionId = src.GeneracionId AND tgt.Fecha = src.Fecha)
        WHEN MATCHED THEN UPDATE SET Tipo=src.Tipo, Horas=src.Horas, EsAutoQR=0, ModificadoPor=src.Mod, FechaModificacion=SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (OperadorId,Matricula,GeneracionId,Fecha,Tipo,Horas,EsAutoQR,ModificadoPor,FechaModificacion)
          VALUES (src.OperadorId,src.Matricula,src.GeneracionId,src.Fecha,src.Tipo,src.Horas,0,src.Mod,SYSUTCDATETIME());
      `);
    res.json({ ok: true, horas });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/criterios-asistencia', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT Tipo, Horas, Label, Color FROM dbo.CriterioAsistencia ORDER BY Tipo');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/criterios-asistencia', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const criterios = req.body;
    if (!Array.isArray(criterios)) return res.status(400).json({ error: 'Se espera un array' });
    for (const c of criterios) {
      await pool.request()
        .input('Tipo', sql.NVarChar(10), c.Tipo)
        .input('Horas', sql.Decimal(5, 1), Number(c.Horas))
        .input('Label', sql.NVarChar(50), c.Label)
        .input('Color', sql.NVarChar(20), c.Color)
        .query(`UPDATE dbo.CriterioAsistencia SET Horas=@Horas, Label=@Label, Color=@Color WHERE Tipo=@Tipo`);
    }
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Asistencia por generación ────────────────────────────────────────────────
app.get('/api/asistencia', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });

    const { generacionId, fecha } = req.query;
    if (!generacionId) return res.status(400).json({ error: 'generacionId requerido' });
    const fechaDia = fecha || new Date().toISOString().substring(0, 10);

    // 1. Todos los alumnos de la generación desde UDAT
    const alumnosRes = await poolUDAT.request()
      .input('genId', sql.Int, Number(generacionId))
      .query(`
        WITH AplicacionUnica AS (
          SELECT a.OperadorId,
            ROW_NUMBER() OVER (PARTITION BY a.OperadorId ORDER BY a.FechaAplicacion DESC) AS rn
          FROM dbo.Aplicacion a
          WHERE a.Eliminado = 0 AND a.GeneracionId = @genId
        )
        SELECT
          op.OperadorId,
          op.Matricula,
          LTRIM(RTRIM(
            ISNULL(op.Nombre,'') + ' ' + ISNULL(op.ApellidoPaterno,'') + ' ' + ISNULL(op.ApellidoMaterno,'')
          )) AS Nombre
        FROM dbo.Operador op
        INNER JOIN AplicacionUnica au ON op.OperadorId = au.OperadorId AND au.rn = 1
        WHERE (op.Eliminado = 0 OR op.Eliminado IS NULL)
        ORDER BY op.ApellidoPaterno, op.Nombre
      `);

    // 2. Registros de acceso del día desde biUDAT
    const accesosRes = await pool.request()
      .input('fecha', sql.Date, fechaDia)
      .query(`
        SELECT Matricula, TipoAcceso, FechaHora
        FROM dbo.RegistroAccesoAlumnos
        WHERE CAST(FechaHora AS DATE) = @fecha
        ORDER BY FechaHora ASC
      `);

    // 3. Merge: por cada alumno buscar su primer Entrada y última Salida
    const accesosMap = {};
    for (const r of accesosRes.recordset) {
      const m = (r.Matricula || '').trim();
      if (!accesosMap[m]) accesosMap[m] = { entradas: [], salidas: [] };
      if (r.TipoAcceso === 'Entrada') accesosMap[m].entradas.push(r.FechaHora);
      if (r.TipoAcceso === 'Salida')  accesosMap[m].salidas.push(r.FechaHora);
    }

    const alumnos = alumnosRes.recordset.map(a => {
      const m = (a.Matricula || '').trim();
      const acc = accesosMap[m];
      return {
        OperadorId:   a.OperadorId,
        Matricula:    a.Matricula,
        Nombre:       a.Nombre,
        Presente:     !!(acc && acc.entradas.length > 0),
        HoraEntrada:  acc && acc.entradas.length  ? acc.entradas[0]  : null,
        HoraSalida:   acc && acc.salidas.length   ? acc.salidas[acc.salidas.length - 1] : null,
      };
    });

    res.json({ fecha: fechaDia, alumnos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Acceso Alumnos QR ────────────────────────────────────────────────────────
app.delete('/api/acceso-alumnos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin puede eliminar registros' });
    const id = Number(req.params.id);
    await pool.request().input('id', sql.Int, id)
      .query('DELETE FROM dbo.RegistroAccesoAlumnos WHERE RegistroId = @id');
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/acceso-alumnos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const fecha = req.query.fecha || new Date().toISOString().substring(0, 10);
    const result = await pool.request()
      .input('fecha', sql.Date, fecha)
      .query(`
        SELECT RegistroId, OperadorId, Matricula, Nombre, TipoAcceso, FechaHora, RegistradoPor
        FROM dbo.RegistroAccesoAlumnos
        WHERE CAST(FechaHora AS DATE) = @fecha
        ORDER BY FechaHora DESC
      `);
    res.json(result.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/acceso-alumnos/alumno', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { matricula, fecha } = req.query;
    if (!matricula) return res.status(400).json({ error: 'matricula requerida' });
    const fechaFiltro = fecha || new Date().toISOString().substring(0, 10);
    const result = await pool.request()
      .input('matricula', sql.NVarChar(100), matricula.trim())
      .input('fecha', sql.Date, fechaFiltro)
      .query(`
        SELECT RegistroId, Matricula, Nombre, TipoAcceso, FechaHora, RegistradoPor
        FROM dbo.RegistroAccesoAlumnos
        WHERE Matricula = @matricula
          AND CAST(FechaHora AS DATE) = @fecha
        ORDER BY FechaHora ASC
      `);
    res.json(result.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/acceso-alumnos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { matricula, tipoAcceso } = req.body;
    if (!matricula || !tipoAcceso) return res.status(400).json({ error: 'Matrícula y tipoAcceso son requeridos' });

    // Buscar en UDAT.dbo.Operador con conexión dedicada
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a base UDAT' });
    const op = await poolUDAT.request()
      .input('mat', sql.NVarChar(100), matricula.trim())
      .query(`
        SELECT TOP 1 OperadorId,
          LTRIM(RTRIM(ISNULL(Nombre,'') + ' ' + ISNULL(ApellidoPaterno,'') + ' ' + ISNULL(ApellidoMaterno,''))) AS NombreCompleto,
          Matricula, EstatusId
        FROM dbo.Operador
        WHERE Matricula = @mat AND (Eliminado = 0 OR Eliminado IS NULL)
      `);

    if (!op.recordset.length) {
      return res.status(404).json({ error: `Matrícula "${matricula}" no encontrada en el sistema` });
    }

    const { OperadorId, NombreCompleto, EstatusId } = op.recordset[0];

    if (EstatusId !== 39 && EstatusId !== 42) {
      return res.status(403).json({ error: 'Baja', baja: true, nombre: NombreCompleto });
    }
    const registradoPor = req.usuario?.nombre || req.usuario?.correo || null;

    const ins = await pool.request()
      .input('OperadorId', sql.Int, OperadorId)
      .input('Matricula', sql.NVarChar(100), matricula.trim())
      .input('Nombre', sql.NVarChar(300), NombreCompleto)
      .input('TipoAcceso', sql.NVarChar(20), tipoAcceso)
      .input('RegistradoPor', sql.NVarChar(200), registradoPor)
      .query(`
        INSERT INTO dbo.RegistroAccesoAlumnos (OperadorId, Matricula, Nombre, TipoAcceso, RegistradoPor)
        OUTPUT INSERTED.*
        VALUES (@OperadorId, @Matricula, @Nombre, @TipoAcceso, @RegistradoPor)
      `);

    res.json(ins.recordset[0]);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── DVIR Público (sin autenticación) ────────────────────────────────────────
app.get('/api/dvir-publico/vehiculos', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT VehiculoId, Marca, Modelo, Placa, Año, Color,
             LTRIM(RTRIM(Marca + ' ' + Modelo + ' (' + Placa + ')')) AS Nombre
      FROM dbo.Vehiculos WHERE Activo=1 ORDER BY Marca, Modelo
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/dvir-publico/semirremolques', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query('SELECT SemirremolqueId, Nombre, Empresa, Marca, Año FROM Semirremolques WHERE Activo=1 ORDER BY Nombre');
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/dvir-publico/upload', async (req, res) => {
  try {
    const { base64 } = req.body;
    if (!base64) return res.status(400).json({ error: 'No se recibió imagen' });
    const result = await cloudinary.uploader.upload(base64, {
      folder: 'dvir',
      resource_type: 'image',
    });
    res.json({ url: result.secure_url });
  } catch (err) {
    res.status(500).json({ error: err.message || 'No se pudo subir la imagen' });
  }
});

app.post('/api/dvir-publico', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoId, vehiculoNombre, vin, ubicacion, matricula, odometro,
            tipoInspeccion, estadoSeguridad, operadorNombre, fotos = [], puntos = [],
            tipoDVIR, semirremolqueId, semirremolqueNombre } = req.body;
    if (!vehiculoNombre || !tipoInspeccion || !estadoSeguridad)
      return res.status(400).json({ error: 'vehiculoNombre, tipoInspeccion y estadoSeguridad son requeridos' });
    if (!operadorNombre)
      return res.status(400).json({ error: 'operadorNombre es requerido' });

    const defectos = puntos.filter(p => p.estado === 'defecto').length;

    const ins = await pool.request()
      .input('vid',  sql.Int,          vehiculoId || null)
      .input('vn',   sql.NVarChar(200), vehiculoNombre)
      .input('vin',  sql.NVarChar(50),  vin || null)
      .input('ub',   sql.NVarChar(500), ubicacion || null)
      .input('mat',  sql.NVarChar(50),  matricula || null)
      .input('od',   sql.Decimal(10,2), odometro || null)
      .input('ti',   sql.NVarChar(20),  tipoInspeccion)
      .input('es',   sql.NVarChar(20),  estadoSeguridad)
      .input('def',  sql.Int,           defectos)
      .input('cp',   sql.NVarChar(200), operadorNombre)
      .input('td',   sql.NVarChar(30),  tipoDVIR || 'solo_vehiculo')
      .input('sid',  sql.Int,           semirremolqueId || null)
      .input('sn',   sql.NVarChar(200), semirremolqueNombre || null)
      .query(`INSERT INTO dbo.DVIR (VehiculoId,VehiculoNombre,VIN,Ubicacion,Matricula,Odometro,TipoInspeccion,EstadoSeguridad,Defectos,CreadoPor,TipoDVIR,SemirremolqueId,SemirremolqueNombre)
              OUTPUT INSERTED.DVIRId
              VALUES (@vid,@vn,@vin,@ub,@mat,@od,@ti,@es,@def,@cp,@td,@sid,@sn)`);
    const dvirId = ins.recordset[0].DVIRId;

    for (const f of fotos) {
      await pool.request()
        .input('did', sql.Int,           dvirId)
        .input('ang', sql.NVarChar(50),  f.angulo)
        .input('url', sql.NVarChar(1000),f.url)
        .query(`INSERT INTO dbo.DVIRFoto (DVIRId,Angulo,FotoUrl) VALUES (@did,@ang,@url)`);
    }
    for (const p of puntos) {
      await pool.request()
        .input('did', sql.Int,            dvirId)
        .input('cat', sql.NVarChar(100),  p.categoria)
        .input('nom', sql.NVarChar(200),  p.nombre)
        .input('est', sql.NVarChar(10),   p.estado)
        .input('url', sql.NVarChar(1000), p.fotoUrl || null)
        .input('com', sql.NVarChar(2000), p.comentario || null)
        .query(`INSERT INTO dbo.DVIRPunto (DVIRId,Categoria,Nombre,Estado,FotoUrl,Comentario) VALUES (@did,@cat,@nom,@est,@url,@com)`);
    }
    res.json({ DVIRId: dvirId, ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── DVIR — Vehículos (usa catálogo existente dbo.Vehiculos) ─────────────────
app.get('/api/dvir/vehiculos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT VehiculoId, Marca, Modelo, Placa, Año, Color,
             LTRIM(RTRIM(Marca + ' ' + Modelo + ' (' + Placa + ')')) AS Nombre
      FROM dbo.Vehiculos WHERE Activo=1 ORDER BY Marca, Modelo
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── DVIR — Inspecciones ─────────────────────────────────────────────────────
app.get('/api/dvir', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoId, tipo, estado, desde, hasta } = req.query;
    let where = 'WHERE d.Eliminado=0';
    const req2 = pool.request();
    if (vehiculoId) { where += ' AND d.VehiculoId=@vid'; req2.input('vid', sql.Int, Number(vehiculoId)); }
    if (tipo)       { where += ' AND d.TipoInspeccion=@tipo'; req2.input('tipo', sql.NVarChar(20), tipo); }
    if (estado)     { where += ' AND d.EstadoSeguridad=@est'; req2.input('est', sql.NVarChar(20), estado); }
    if (desde)      { where += ' AND CAST(d.FechaCreacion AS DATE)>=@desde'; req2.input('desde', sql.Date, desde); }
    if (hasta)      { where += ' AND CAST(d.FechaCreacion AS DATE)<=@hasta'; req2.input('hasta', sql.Date, hasta); }
    const r = await req2.query(`
      SELECT d.DVIRId, d.VehiculoNombre, d.VIN, d.Ubicacion, d.TipoInspeccion,
             d.EstadoSeguridad, d.Defectos, d.CreadoPor,
             CONVERT(NVARCHAR(19), d.FechaCreacion, 120) AS FechaCreacion,
             (SELECT COUNT(*) FROM dbo.DVIRPunto WHERE DVIRId=d.DVIRId AND Estado='defecto' AND Resuelto=1) AS Resueltos
      FROM dbo.DVIR d ${where}
      ORDER BY d.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/dvir/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    const [dvir, fotos, puntos] = await Promise.all([
      pool.request().input('id', sql.Int, id)
        .query(`SELECT * FROM dbo.DVIR WHERE DVIRId=@id AND Eliminado=0`),
      pool.request().input('id', sql.Int, id)
        .query(`SELECT * FROM dbo.DVIRFoto WHERE DVIRId=@id ORDER BY DVIRFotoId`),
      pool.request().input('id', sql.Int, id)
        .query(`SELECT * FROM dbo.DVIRPunto WHERE DVIRId=@id ORDER BY DVIRPuntoId`),
    ]);
    if (!dvir.recordset.length) return res.status(404).json({ error: 'No encontrado' });
    res.json({ ...dvir.recordset[0], fotos: fotos.recordset, puntos: puntos.recordset });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/dvir', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoId, vehiculoNombre, vin, ubicacion, matricula, odometro,
            tipoInspeccion, estadoSeguridad, fotos = [], puntos = [] } = req.body;
    if (!vehiculoNombre || !tipoInspeccion || !estadoSeguridad)
      return res.status(400).json({ error: 'vehiculoNombre, tipoInspeccion y estadoSeguridad son requeridos' });

    const defectos = puntos.filter(p => p.estado === 'defecto').length;
    const creadoPor = req.usuario?.nombre || req.usuario?.correo || null;

    const ins = await pool.request()
      .input('vid',  sql.Int,          vehiculoId || null)
      .input('vn',   sql.NVarChar(200), vehiculoNombre)
      .input('vin',  sql.NVarChar(50),  vin || null)
      .input('ub',   sql.NVarChar(500), ubicacion || null)
      .input('mat',  sql.NVarChar(50),  matricula || null)
      .input('od',   sql.Decimal(10,2), odometro || null)
      .input('ti',   sql.NVarChar(20),  tipoInspeccion)
      .input('es',   sql.NVarChar(20),  estadoSeguridad)
      .input('def',  sql.Int,           defectos)
      .input('cp',   sql.NVarChar(200), creadoPor)
      .query(`INSERT INTO dbo.DVIR (VehiculoId,VehiculoNombre,VIN,Ubicacion,Matricula,Odometro,TipoInspeccion,EstadoSeguridad,Defectos,CreadoPor)
              OUTPUT INSERTED.DVIRId
              VALUES (@vid,@vn,@vin,@ub,@mat,@od,@ti,@es,@def,@cp)`);
    const dvirId = ins.recordset[0].DVIRId;

    for (const f of fotos) {
      await pool.request()
        .input('did', sql.Int,           dvirId)
        .input('ang', sql.NVarChar(50),  f.angulo)
        .input('url', sql.NVarChar(1000),f.url)
        .query(`INSERT INTO dbo.DVIRFoto (DVIRId,Angulo,FotoUrl) VALUES (@did,@ang,@url)`);
    }
    for (const p of puntos) {
      await pool.request()
        .input('did', sql.Int,            dvirId)
        .input('cat', sql.NVarChar(100),  p.categoria)
        .input('nom', sql.NVarChar(200),  p.nombre)
        .input('est', sql.NVarChar(10),   p.estado)
        .input('url', sql.NVarChar(1000), p.fotoUrl || null)
        .input('com', sql.NVarChar(2000), p.comentario || null)
        .query(`INSERT INTO dbo.DVIRPunto (DVIRId,Categoria,Nombre,Estado,FotoUrl,Comentario) VALUES (@did,@cat,@nom,@est,@url,@com)`);
    }
    res.json({ DVIRId: dvirId, ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Marcar/desmarcar un defecto como resuelto
app.patch('/api/dvir/puntos/:puntoId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const puntoId = Number(req.params.puntoId);
    const { resuelto } = req.body;
    if (typeof resuelto !== 'boolean') return res.status(400).json({ error: 'resuelto (boolean) requerido' });
    await pool.request()
      .input('id', sql.Int, puntoId)
      .input('r',  sql.Bit, resuelto ? 1 : 0)
      .query(`UPDATE dbo.DVIRPunto SET Resuelto=@r WHERE DVIRPuntoId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/dvir/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    await pool.request().input('id', sql.Int, Number(req.params.id))
      .query(`UPDATE dbo.DVIR SET Eliminado=1 WHERE DVIRId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── CONTROL DIESEL ───────────────────────────────────────────────────────────

// POST /api/diesel/cargas — registrar carga, calcula rendimiento automáticamente
app.post('/api/diesel/cargas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoId, vehiculoNombre, fecha, tipo, litros, kmActual,
            valorPesos, folioTicket, terminal, operadorNombre, urlFotoTicket } = req.body;
    if (!vehiculoNombre || !fecha || !litros || !kmActual)
      return res.status(400).json({ error: 'Faltan campos requeridos (vehiculoNombre, fecha, litros, kmActual)' });

    // Buscar carga anterior del mismo vehículo (mismo tipo) para calcular rendimiento
    const prevRes = await pool.request()
      .input('vnombre', sql.NVarChar(200), vehiculoNombre)
      .input('vtipo',   sql.NVarChar(10),  tipo || 'diesel')
      .query(`
        SELECT TOP 1 KmActual FROM dbo.ControlDiesel
        WHERE VehiculoNombre=@vnombre AND Tipo=@vtipo AND Eliminado=0
        ORDER BY Fecha DESC, CargaId DESC
      `);
    const kmAnterior   = prevRes.recordset[0]?.KmActual ?? null;
    const kmRecorridos = kmAnterior != null ? (Number(kmActual) - kmAnterior) : null;
    const rendimiento  = (kmRecorridos != null && Number(litros) > 0)
      ? Math.round((kmRecorridos / Number(litros)) * 100) / 100
      : null;

    const r = await pool.request()
      .input('vid',   sql.Int,            vehiculoId ? Number(vehiculoId) : null)
      .input('vnom',  sql.NVarChar(200),  vehiculoNombre)
      .input('fecha', sql.Date,           new Date(fecha))
      .input('tipo',  sql.NVarChar(10),   tipo || 'diesel')
      .input('lts',   sql.Decimal(10,2),  Number(litros))
      .input('kma',   sql.Int,            Number(kmActual))
      .input('kmant', sql.Int,            kmAnterior)
      .input('kmrec', sql.Int,            kmRecorridos)
      .input('rend',  sql.Decimal(10,2),  rendimiento)
      .input('valor', sql.Decimal(12,2),  valorPesos ? Number(valorPesos) : null)
      .input('folio', sql.NVarChar(50),   folioTicket || null)
      .input('term',  sql.NVarChar(200),  terminal || null)
      .input('oper',  sql.NVarChar(200),  operadorNombre || null)
      .input('foto',  sql.NVarChar(1000), urlFotoTicket || null)
      .input('creador', sql.NVarChar(150), req.usuario?.nombre || null)
      .query(`
        INSERT INTO dbo.ControlDiesel
          (VehiculoId,VehiculoNombre,Fecha,Tipo,Litros,KmActual,KmAnterior,
           KmRecorridos,Rendimiento,ValorPesos,FolioTicket,Terminal,
           OperadorNombre,UrlFotoTicket,CreadoPor)
        OUTPUT inserted.CargaId
        VALUES (@vid,@vnom,@fecha,@tipo,@lts,@kma,@kmant,
                @kmrec,@rend,@valor,@folio,@term,
                @oper,@foto,@creador)
      `);
    res.json({ cargaId: r.recordset[0].CargaId, rendimiento, kmRecorridos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/diesel/cargas — listar con filtros opcionales
app.get('/api/diesel/cargas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoNombre, tipo, desde, hasta } = req.query;
    const r = pool.request();
    const conds = ["Eliminado=0"];
    if (vehiculoNombre) { r.input('vn', sql.NVarChar(200), `%${vehiculoNombre}%`); conds.push("VehiculoNombre LIKE @vn"); }
    if (tipo)           { r.input('tp', sql.NVarChar(10),  tipo);                  conds.push("Tipo=@tp"); }
    if (desde)          { r.input('de', sql.Date, new Date(desde));                conds.push("Fecha>=@de"); }
    if (hasta)          { r.input('ha', sql.Date, new Date(hasta));                conds.push("Fecha<=@ha"); }
    const where = conds.join(' AND ');
    const result = await r.query(`
      SELECT CargaId,VehiculoId,VehiculoNombre,Fecha,Tipo,Litros,KmActual,
             KmAnterior,KmRecorridos,Rendimiento,ValorPesos,FolioTicket,
             Terminal,OperadorNombre,UrlFotoTicket,CreadoPor,FechaRegistro
      FROM dbo.ControlDiesel WHERE ${where}
      ORDER BY Fecha DESC, CargaId DESC
    `);
    res.json(result.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/diesel/cargas/:id — editar registro (admin / encargado_vehiculos)
app.put('/api/diesel/cargas/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { rol } = req.usuario;
    if (rol !== 'admin' && rol !== 'encargado_vehiculos') return res.status(403).json({ error: 'Sin permiso' });
    const id = Number(req.params.id);
    const { vehiculoNombre, fecha, tipo, litros, kmActual, valorPesos, folioTicket, operadorNombre } = req.body;

    // Buscar registro anterior (mismo vehículo+tipo, excluyendo el actual)
    const prevRes = await pool.request()
      .input('vn2', sql.NVarChar(200), vehiculoNombre)
      .input('ti2', sql.NVarChar(10),  tipo)
      .input('id2', sql.Int,           id)
      .query(`SELECT TOP 1 CargaId, KmActual FROM dbo.ControlDiesel
              WHERE VehiculoNombre=@vn2 AND Tipo=@ti2 AND CargaId<>@id2 AND Eliminado=0
                AND CargaId < @id2
              ORDER BY Fecha DESC, CargaId DESC`);
    const kmAnterior   = prevRes.recordset[0]?.KmActual ?? null;
    const kmRecorridos = kmAnterior != null ? (Number(kmActual) - kmAnterior) : null;
    const rendimiento  = (kmRecorridos != null && Number(litros) > 0)
      ? Math.round((kmRecorridos / Number(litros)) * 100) / 100 : null;

    await pool.request()
      .input('id',   sql.Int,           id)
      .input('vn',   sql.NVarChar(200), vehiculoNombre)
      .input('fe',   sql.Date,          fecha ? new Date(fecha) : null)
      .input('ti',   sql.NVarChar(10),  tipo)
      .input('li',   sql.Decimal(10,2), litros)
      .input('km',   sql.Int,           kmActual)
      .input('kma',  sql.Int,           kmAnterior)
      .input('kmr',  sql.Int,           kmRecorridos)
      .input('ren',  sql.Decimal(10,2), rendimiento)
      .input('vp',   sql.Decimal(12,2), valorPesos ?? null)
      .input('fo',   sql.NVarChar(50),  folioTicket ?? null)
      .input('op',   sql.NVarChar(200), operadorNombre ?? null)
      .query(`UPDATE dbo.ControlDiesel SET
        VehiculoNombre=@vn, Fecha=@fe, Tipo=@ti, Litros=@li,
        KmActual=@km, KmAnterior=@kma, KmRecorridos=@kmr, Rendimiento=@ren,
        ValorPesos=@vp, FolioTicket=@fo, OperadorNombre=@op
        WHERE CargaId=@id AND Eliminado=0`);

    // Recalcular el registro inmediatamente posterior (si existe)
    const nextRes = await pool.request()
      .input('vn3', sql.NVarChar(200), vehiculoNombre)
      .input('ti3', sql.NVarChar(10),  tipo)
      .input('id3', sql.Int,           id)
      .query(`SELECT TOP 1 CargaId, Litros FROM dbo.ControlDiesel
              WHERE VehiculoNombre=@vn3 AND Tipo=@ti3 AND CargaId>@id3 AND Eliminado=0
              ORDER BY CargaId ASC`);
    if (nextRes.recordset[0]) {
      const next = nextRes.recordset[0];
      const kmrNext  = Number(kmActual) > 0 ? null : null; // se recalcula abajo
      const nextKmActualRes = await pool.request()
        .input('nid', sql.Int, next.CargaId)
        .query(`SELECT KmActual FROM dbo.ControlDiesel WHERE CargaId=@nid`);
      const nextKmActual  = nextKmActualRes.recordset[0]?.KmActual ?? null;
      const nextKmRec     = nextKmActual != null ? (nextKmActual - Number(kmActual)) : null;
      const nextRend      = (nextKmRec != null && Number(next.Litros) > 0)
        ? Math.round((nextKmRec / Number(next.Litros)) * 100) / 100 : null;
      await pool.request()
        .input('nid2', sql.Int,          next.CargaId)
        .input('nkma', sql.Int,          Number(kmActual))
        .input('nkmr', sql.Int,          nextKmRec)
        .input('nren', sql.Decimal(10,2),nextRend)
        .query(`UPDATE dbo.ControlDiesel SET KmAnterior=@nkma, KmRecorridos=@nkmr, Rendimiento=@nren WHERE CargaId=@nid2`);
    }

    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/diesel/cargas/:id — soft delete (admin)
app.delete('/api/diesel/cargas/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    await pool.request().input('id', sql.Int, Number(req.params.id))
      .query(`UPDATE dbo.ControlDiesel SET Eliminado=1 WHERE CargaId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/diesel/precio — precios por tipo de combustible
app.get('/api/diesel/precio', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(
      `SELECT Clave, Valor FROM dbo.ConfigDiesel WHERE Clave IN ('PrecioDiesel','PrecioGasolina','PrecioUrea')`
    );
    const map = {};
    r.recordset.forEach(row => { map[row.Clave] = parseFloat(row.Valor) || 0; });
    res.json({
      diesel:   map['PrecioDiesel']   ?? 0,
      gasolina: map['PrecioGasolina'] ?? 0,
      urea:     map['PrecioUrea']     ?? 0,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/diesel/precio — actualizar precios (admin / encargado_vehiculos)
app.put('/api/diesel/precio', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { rol } = req.usuario;
    if (rol !== 'admin' && rol !== 'encargado_vehiculos') return res.status(403).json({ error: 'Sin permiso' });
    const claves = { diesel: 'PrecioDiesel', gasolina: 'PrecioGasolina', urea: 'PrecioUrea' };
    for (const [tipo, clave] of Object.entries(claves)) {
      if (req.body[tipo] !== undefined) {
        const val = parseFloat(req.body[tipo]);
        if (isNaN(val) || val < 0) return res.status(400).json({ error: `Precio inválido para ${tipo}` });
        await pool.request()
          .input('v',  sql.NVarChar(200), String(val))
          .input('by', sql.NVarChar(150), req.usuario.nombre)
          .input('cl', sql.NVarChar(50),  clave)
          .query(`UPDATE dbo.ConfigDiesel SET Valor=@v, ActualizadoPor=@by, FechaUpdate=GETDATE() WHERE Clave=@cl`);
      }
    }
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── Diesel Público (sin autenticación) ──────────────────────────────────────

app.get('/api/diesel/publico/vehiculos', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT VehiculoId, Marca, Modelo, Placa, Año, Color,
             LTRIM(RTRIM(Marca + ' ' + Modelo + ' (' + Placa + ')')) AS Nombre
      FROM dbo.Vehiculos WHERE Activo=1 ORDER BY Marca, Modelo
    `);
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/diesel/publico/precios', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(
      `SELECT Clave, Valor FROM dbo.ConfigDiesel WHERE Clave IN ('PrecioDiesel','PrecioGasolina','PrecioUrea')`
    );
    const map = {};
    r.recordset.forEach(row => { map[row.Clave] = parseFloat(row.Valor) || 0; });
    res.json({
      diesel:   map['PrecioDiesel']   ?? 0,
      gasolina: map['PrecioGasolina'] ?? 0,
      urea:     map['PrecioUrea']     ?? 0,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/diesel/publico/cargas', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { vehiculoId, vehiculoNombre, fecha, tipo, litros, kmActual,
            valorPesos, folioTicket, operadorNombre, urlFotoTicket } = req.body;
    if (!vehiculoNombre || !fecha || !litros || !kmActual)
      return res.status(400).json({ error: 'Faltan campos requeridos (vehiculoNombre, fecha, litros, kmActual)' });

    const prevRes = await pool.request()
      .input('vnombre', sql.NVarChar(200), vehiculoNombre)
      .input('vtipo',   sql.NVarChar(10),  tipo || 'diesel')
      .query(`
        SELECT TOP 1 KmActual FROM dbo.ControlDiesel
        WHERE VehiculoNombre=@vnombre AND Tipo=@vtipo AND Eliminado=0
        ORDER BY Fecha DESC, CargaId DESC
      `);
    const kmAnterior   = prevRes.recordset[0]?.KmActual ?? null;
    const kmRecorridos = kmAnterior != null ? (Number(kmActual) - kmAnterior) : null;
    const rendimiento  = (kmRecorridos != null && Number(litros) > 0)
      ? Math.round((kmRecorridos / Number(litros)) * 100) / 100
      : null;

    const r = await pool.request()
      .input('vid',   sql.Int,            vehiculoId ? Number(vehiculoId) : null)
      .input('vnom',  sql.NVarChar(200),  vehiculoNombre)
      .input('fecha', sql.Date,           new Date(fecha))
      .input('tipo',  sql.NVarChar(10),   tipo || 'diesel')
      .input('lts',   sql.Decimal(10,2),  Number(litros))
      .input('kma',   sql.Int,            Number(kmActual))
      .input('kmant', sql.Int,            kmAnterior)
      .input('kmrec', sql.Int,            kmRecorridos)
      .input('rend',  sql.Decimal(10,2),  rendimiento)
      .input('valor', sql.Decimal(12,2),  valorPesos ? Number(valorPesos) : null)
      .input('folio', sql.NVarChar(50),   folioTicket || null)
      .input('oper',  sql.NVarChar(200),  operadorNombre || null)
      .input('foto',  sql.NVarChar(1000), urlFotoTicket || null)
      .input('creador', sql.NVarChar(150), operadorNombre || 'Portal Público')
      .query(`
        INSERT INTO dbo.ControlDiesel
          (VehiculoId,VehiculoNombre,Fecha,Tipo,Litros,KmActual,KmAnterior,
           KmRecorridos,Rendimiento,ValorPesos,FolioTicket,
           OperadorNombre,UrlFotoTicket,CreadoPor)
        OUTPUT inserted.CargaId
        VALUES (@vid,@vnom,@fecha,@tipo,@lts,@kma,@kmant,
                @kmrec,@rend,@valor,@folio,
                @oper,@foto,@creador)
      `);
    res.json({ cargaId: r.recordset[0].CargaId, rendimiento, kmRecorridos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════════════════════════════════
// FORMULARIOS
// ═══════════════════════════════════════════════════════════════════════════════

// Función auxiliar para cargar un formulario completo (secciones + preguntas + opciones)
async function cargarFormularioCompleto(formId) {
  const [fRes, sRes, pRes, oRes] = await Promise.all([
    pool.request().input('id', sql.Int, formId)
      .query(`SELECT * FROM dbo.Formularios WHERE FormularioId=@id`),
    pool.request().input('id', sql.Int, formId)
      .query(`SELECT * FROM dbo.FormSecciones WHERE FormularioId=@id ORDER BY Orden`),
    pool.request().input('id', sql.Int, formId)
      .query(`SELECT p.* FROM dbo.FormPreguntas p
              JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
              WHERE s.FormularioId=@id ORDER BY p.SeccionId, p.Orden`),
    pool.request().input('id', sql.Int, formId)
      .query(`SELECT o.* FROM dbo.FormOpciones o
              JOIN dbo.FormPreguntas p ON p.PreguntaId=o.PreguntaId
              JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
              WHERE s.FormularioId=@id ORDER BY o.PreguntaId, o.Orden`),
  ]);
  const form = fRes.recordset[0];
  if (!form) return null;
  const opcionesByPregunta = {};
  oRes.recordset.forEach(o => {
    if (!opcionesByPregunta[o.PreguntaId]) opcionesByPregunta[o.PreguntaId] = [];
    opcionesByPregunta[o.PreguntaId].push(o);
  });
  const preguntasBySeccion = {};
  pRes.recordset.forEach(p => {
    if (!preguntasBySeccion[p.SeccionId]) preguntasBySeccion[p.SeccionId] = [];
    preguntasBySeccion[p.SeccionId].push({ ...p, opciones: opcionesByPregunta[p.PreguntaId] || [] });
  });
  form.secciones = sRes.recordset.map(s => ({ ...s, preguntas: preguntasBySeccion[s.SeccionId] || [] }));
  return form;
}

// GET /api/formularios — lista todos (admin/web)
app.get('/api/formularios', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(
      `SELECT FormularioId, Nombre, Descripcion, Activo, VisibleEnApp, FechaCreacion FROM dbo.Formularios ORDER BY FechaCreacion DESC`
    );
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/activos — solo activos (app)
app.get('/api/formularios/activos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(
      `SELECT FormularioId, Nombre, Descripcion FROM dbo.Formularios WHERE Activo=1 AND VisibleEnApp=1 ORDER BY Nombre`
    );
    res.json(r.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/publico/lista — formularios activos (sin autenticación)
app.get('/api/formularios/publico/lista', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .query(`SELECT FormularioId, Nombre, Descripcion FROM dbo.Formularios
              WHERE Activo=1
                AND FormularioId NOT IN (SELECT FormularioId FROM dbo.PortalFormularios)
              ORDER BY Nombre`);
    res.json(r.recordset.map(f => ({ ...f, Slug: String(f.FormularioId) })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/publico/:id — obtener formulario activo (sin autenticación)
app.get('/api/formularios/publico/:id', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const formId = Number(req.params.id);
    if (isNaN(formId)) return res.status(400).json({ error: 'ID inválido' });
    const form = await cargarFormularioCompleto(formId);
    if (!form || !form.Activo) return res.status(404).json({ error: 'Formulario no encontrado o inactivo' });
    res.json(form);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/formularios/publico/:id/responder — enviar respuesta (sin autenticación)
app.post('/api/formularios/publico/:id/responder', async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const formId = Number(req.params.id);
    if (isNaN(formId)) return res.status(400).json({ error: 'ID inválido' });
    const { nombreUsuario = 'Anónimo', valores = [] } = req.body;

    const chk = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT FormularioId FROM dbo.Formularios WHERE FormularioId=@id AND Activo=1`);
    if (!chk.recordset.length) return res.status(404).json({ error: 'Formulario no encontrado o inactivo' });

    const rRes = await pool.request()
      .input('fid', sql.Int, formId)
      .input('op', sql.NVarChar(200), nombreUsuario)
      .query(`INSERT INTO dbo.FormRespuestas(FormularioId,OperadorNombre) OUTPUT INSERTED.RespuestaId VALUES(@fid,@op)`);
    const respuestaId = rRes.recordset[0].RespuestaId;

    for (const rv of valores) {
      await pool.request()
        .input('rid', sql.Int, respuestaId)
        .input('pid', sql.Int, Number(rv.preguntaId))
        .input('v', sql.NVarChar(sql.MAX), rv.valor != null ? String(rv.valor) : null)
        .query(`INSERT INTO dbo.FormRespuestaValores(RespuestaId,PreguntaId,Valor) VALUES(@rid,@pid,@v)`);
    }

    res.status(201).json({ ok: true, respuestaId });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/:id — detalle completo
app.get('/api/formularios/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const form = await cargarFormularioCompleto(Number(req.params.id));
    if (!form) return res.status(404).json({ error: 'Formulario no encontrado' });
    res.json(form);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/formularios — crear (admin)
app.post('/api/formularios', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const { nombre, descripcion, secciones = [] } = req.body;
    if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });

    const fRes = await pool.request()
      .input('n', sql.NVarChar(200), nombre)
      .input('d', sql.NVarChar(500), descripcion || null)
      .query(`INSERT INTO dbo.Formularios(Nombre,Descripcion) OUTPUT INSERTED.FormularioId VALUES(@n,@d)`);
    const formId = fRes.recordset[0].FormularioId;

    for (let si = 0; si < secciones.length; si++) {
      const sec = secciones[si];
      const sRes = await pool.request()
        .input('fid', sql.Int, formId)
        .input('t', sql.NVarChar(200), sec.titulo || '')
        .input('inst', sql.NVarChar(1000), sec.instrucciones || null)
        .input('o', sql.Int, si)
        .query(`INSERT INTO dbo.FormSecciones(FormularioId,Titulo,Instrucciones,Orden) OUTPUT INSERTED.SeccionId VALUES(@fid,@t,@inst,@o)`);
      const secId = sRes.recordset[0].SeccionId;

      for (let pi = 0; pi < (sec.preguntas || []).length; pi++) {
        const preg = sec.preguntas[pi];
        const pRes = await pool.request()
          .input('sid', sql.Int, secId)
          .input('tx', sql.NVarChar(500), preg.texto || '')
          .input('tr', sql.NVarChar(50), preg.tipoRespuesta || 'si_no_na')
          .input('req', sql.Bit, preg.requerida ? 1 : 0)
          .input('or', sql.Int, pi)
          .query(`INSERT INTO dbo.FormPreguntas(SeccionId,Texto,TipoRespuesta,Requerida,Orden) OUTPUT INSERTED.PreguntaId VALUES(@sid,@tx,@tr,@req,@or)`);
        const pregId = pRes.recordset[0].PreguntaId;

        for (let oi = 0; oi < (preg.opciones || []).length; oi++) {
          await pool.request()
            .input('pid', sql.Int, pregId)
            .input('t', sql.NVarChar(200), preg.opciones[oi].texto || '')
            .input('o', sql.Int, oi)
            .query(`INSERT INTO dbo.FormOpciones(PreguntaId,Texto,Orden) VALUES(@pid,@t,@o)`);
        }
      }
    }

    const form = await cargarFormularioCompleto(formId);
    res.status(201).json(form);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/formularios/:id — reemplazar completo (admin)
app.put('/api/formularios/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const formId = Number(req.params.id);
    const { nombre, descripcion, activo, secciones = [] } = req.body;
    if (!nombre) return res.status(400).json({ error: 'Nombre requerido' });

    // Verificar que existe
    const chk = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT FormularioId FROM dbo.Formularios WHERE FormularioId=@id`);
    if (!chk.recordset.length) return res.status(404).json({ error: 'No encontrado' });

    // Actualizar encabezado
    await pool.request()
      .input('id', sql.Int, formId)
      .input('n', sql.NVarChar(200), nombre)
      .input('d', sql.NVarChar(500), descripcion || null)
      .input('a', sql.Bit, activo ? 1 : 0)
      .query(`UPDATE dbo.Formularios SET Nombre=@n,Descripcion=@d,Activo=@a,FechaActualizacion=SYSUTCDATETIME() WHERE FormularioId=@id`);

    // Borrar secciones/preguntas/opciones previas (sin CASCADE, borrar en orden)
    const oldSecs = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT SeccionId FROM dbo.FormSecciones WHERE FormularioId=@id`);
    for (const sec of oldSecs.recordset) {
      const oldPregs = await pool.request().input('sid', sql.Int, sec.SeccionId)
        .query(`SELECT PreguntaId FROM dbo.FormPreguntas WHERE SeccionId=@sid`);
      for (const p of oldPregs.recordset) {
        await pool.request().input('pid', sql.Int, p.PreguntaId)
          .query(`DELETE FROM dbo.FormOpciones WHERE PreguntaId=@pid`);
      }
      await pool.request().input('sid', sql.Int, sec.SeccionId)
        .query(`DELETE FROM dbo.FormPreguntas WHERE SeccionId=@sid`);
    }
    await pool.request().input('id', sql.Int, formId)
      .query(`DELETE FROM dbo.FormSecciones WHERE FormularioId=@id`);

    // Reinsertar secciones / preguntas / opciones
    for (let si = 0; si < secciones.length; si++) {
      const sec = secciones[si];
      const sRes = await pool.request()
        .input('fid', sql.Int, formId)
        .input('t', sql.NVarChar(200), sec.titulo || '')
        .input('inst', sql.NVarChar(1000), sec.instrucciones || null)
        .input('o', sql.Int, si)
        .query(`INSERT INTO dbo.FormSecciones(FormularioId,Titulo,Instrucciones,Orden) OUTPUT INSERTED.SeccionId VALUES(@fid,@t,@inst,@o)`);
      const secId = sRes.recordset[0].SeccionId;

      for (let pi = 0; pi < (sec.preguntas || []).length; pi++) {
        const preg = sec.preguntas[pi];
        const pRes = await pool.request()
          .input('sid', sql.Int, secId)
          .input('tx', sql.NVarChar(500), preg.texto || '')
          .input('tr', sql.NVarChar(50), preg.tipoRespuesta || 'si_no_na')
          .input('req', sql.Bit, preg.requerida ? 1 : 0)
          .input('or', sql.Int, pi)
          .query(`INSERT INTO dbo.FormPreguntas(SeccionId,Texto,TipoRespuesta,Requerida,Orden) OUTPUT INSERTED.PreguntaId VALUES(@sid,@tx,@tr,@req,@or)`);
        const pregId = pRes.recordset[0].PreguntaId;

        for (let oi = 0; oi < (preg.opciones || []).length; oi++) {
          await pool.request()
            .input('pid', sql.Int, pregId)
            .input('t', sql.NVarChar(200), preg.opciones[oi].texto || '')
            .input('o', sql.Int, oi)
            .query(`INSERT INTO dbo.FormOpciones(PreguntaId,Texto,Orden) VALUES(@pid,@t,@o)`);
        }
      }
    }

    const form = await cargarFormularioCompleto(formId);
    res.json(form);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /api/formularios/:id/activo — toggle activo (admin)
app.patch('/api/formularios/:id/activo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const { activo } = req.body;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .input('a', sql.Bit, activo ? 1 : 0)
      .query(`UPDATE dbo.Formularios SET Activo=@a,FechaActualizacion=SYSUTCDATETIME() WHERE FormularioId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// PATCH /api/formularios/:id/visible-app — toggle visibilidad en app movil (admin)
app.patch('/api/formularios/:id/visible-app', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const { visibleEnApp } = req.body;
    await pool.request()
      .input('id', sql.Int, Number(req.params.id))
      .input('v', sql.Bit, visibleEnApp ? 1 : 0)
      .query(`UPDATE dbo.Formularios SET VisibleEnApp=@v,FechaActualizacion=SYSUTCDATETIME() WHERE FormularioId=@id`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/formularios/:id (admin)
app.delete('/api/formularios/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const formId = Number(req.params.id);

    const secs = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT SeccionId FROM dbo.FormSecciones WHERE FormularioId=@id`);
    for (const sec of secs.recordset) {
      const prgs = await pool.request().input('sid', sql.Int, sec.SeccionId)
        .query(`SELECT PreguntaId FROM dbo.FormPreguntas WHERE SeccionId=@sid`);
      for (const p of prgs.recordset) {
        await pool.request().input('pid', sql.Int, p.PreguntaId)
          .query(`DELETE FROM dbo.FormOpciones WHERE PreguntaId=@pid`);
      }
      await pool.request().input('sid', sql.Int, sec.SeccionId)
        .query(`DELETE FROM dbo.FormPreguntas WHERE SeccionId=@sid`);
    }
    await pool.request().input('id', sql.Int, formId)
      .query(`DELETE FROM dbo.FormSecciones WHERE FormularioId=@id`);

    // Borrar también respuestas
    const resps = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT RespuestaId FROM dbo.FormRespuestas WHERE FormularioId=@id`);
    for (const r of resps.recordset) {
      await pool.request().input('rid', sql.Int, r.RespuestaId)
        .query(`DELETE FROM dbo.FormRespuestaValores WHERE RespuestaId=@rid`);
    }
    await pool.request().input('id', sql.Int, formId)
      .query(`DELETE FROM dbo.FormRespuestas WHERE FormularioId=@id`);
    await pool.request().input('id', sql.Int, formId)
      .query(`DELETE FROM dbo.Formularios WHERE FormularioId=@id`);

    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// POST /api/formularios/:id/respuestas — enviar respuesta (app)
app.post('/api/formularios/:id/respuestas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const formId = Number(req.params.id);
    const { respuestas = [] } = req.body; // [{ preguntaId, valor }]
    const operador = req.usuario.nombre || 'Desconocido';

    const rRes = await pool.request()
      .input('fid', sql.Int, formId)
      .input('op', sql.NVarChar(200), operador)
      .query(`INSERT INTO dbo.FormRespuestas(FormularioId,OperadorNombre) OUTPUT INSERTED.RespuestaId VALUES(@fid,@op)`);
    const respuestaId = rRes.recordset[0].RespuestaId;

    for (const rv of respuestas) {
      await pool.request()
        .input('rid', sql.Int, respuestaId)
        .input('pid', sql.Int, Number(rv.preguntaId))
        .input('v', sql.NVarChar(sql.MAX), rv.valor != null ? String(rv.valor) : null)
        .query(`INSERT INTO dbo.FormRespuestaValores(RespuestaId,PreguntaId,Valor) VALUES(@rid,@pid,@v)`);
    }

    res.status(201).json({ respuestaId, ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/respuestas/todas — todas las respuestas de todos los formularios (admin)
app.get('/api/formularios/respuestas/todas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin','encargado_vehiculos'].includes(req.usuario.rol)) return res.status(403).json({ error: 'Sin permiso' });
    const rRes = await pool.request()
      .query(`SELECT r.*, f.Nombre AS FormularioNombre
              FROM dbo.FormRespuestas r
              JOIN dbo.Formularios f ON f.FormularioId=r.FormularioId
              ORDER BY r.FechaEnvio DESC`);
    for (const resp of rRes.recordset) {
      const vRes = await pool.request().input('rid', sql.Int, resp.RespuestaId)
        .query(`SELECT rv.PreguntaId, rv.Valor, p.Texto, p.TipoRespuesta
                FROM dbo.FormRespuestaValores rv
                JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
                JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
                WHERE rv.RespuestaId=@rid ORDER BY s.Orden, p.Orden`);
      resp.valores = vRes.recordset;
    }
    res.json(rRes.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// GET /api/formularios/:id/respuestas — ver respuestas de un formulario (admin / encargado_vehiculos)
app.get('/api/formularios/:id/respuestas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin','encargado_vehiculos'].includes(req.usuario.rol)) return res.status(403).json({ error: 'Sin permiso' });
    const formId = Number(req.params.id);

    const rRes = await pool.request().input('id', sql.Int, formId)
      .query(`SELECT r.*, f.Nombre AS FormularioNombre
              FROM dbo.FormRespuestas r
              JOIN dbo.Formularios f ON f.FormularioId=r.FormularioId
              WHERE r.FormularioId=@id ORDER BY r.FechaEnvio DESC`);

    for (const resp of rRes.recordset) {
      const vRes = await pool.request().input('rid', sql.Int, resp.RespuestaId)
        .query(`SELECT rv.PreguntaId, rv.Valor, p.Texto, p.TipoRespuesta
                FROM dbo.FormRespuestaValores rv
                JOIN dbo.FormPreguntas p ON p.PreguntaId=rv.PreguntaId
                JOIN dbo.FormSecciones s ON s.SeccionId=p.SeccionId
                WHERE rv.RespuestaId=@rid ORDER BY s.Orden, p.Orden`);
      resp.valores = vRes.recordset;
    }

    res.json(rRes.recordset);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/formularios/respuestas/:rid — eliminar una respuesta (admin)
app.delete('/api/formularios/respuestas/:rid', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (req.usuario.rol !== 'admin') return res.status(403).json({ error: 'Solo admin' });
    const rid = Number(req.params.rid);
    await pool.request().input('rid', sql.Int, rid)
      .query(`DELETE FROM dbo.FormRespuestaValores WHERE RespuestaId=@rid`);
    await pool.request().input('rid', sql.Int, rid)
      .query(`DELETE FROM dbo.FormRespuestas WHERE RespuestaId=@rid`);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── ACADEMIA — Cursos, sesiones, inscripciones, asistencia ─────────────────

app.get('/api/academia/dashboard', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM AcademiaCursos WHERE Estado='Activo') AS cursosActivos,
        (SELECT COUNT(*) FROM AcademiaCursos) AS cursosTotal,
        (SELECT COUNT(*) FROM AcademiaInscripciones WHERE Activo=1
          AND CursoAcademiaId IN (SELECT CursoAcademiaId FROM AcademiaCursos WHERE Estado='Activo'))
          AS participantesActivos,
        (SELECT COUNT(*) FROM AcademiaSesiones
          WHERE Fecha >= CAST(GETDATE() AS DATE)
          AND Fecha < DATEADD(DAY,7,CAST(GETDATE() AS DATE)))
          AS sesionesEstaSemana
    `);
    res.json(r.recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/cursos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT c.*,
        (SELECT COUNT(*) FROM AcademiaInscripciones i WHERE i.CursoAcademiaId=c.CursoAcademiaId AND i.Activo=1) AS Inscritos,
        (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS TotalSesiones,
        (SELECT MIN(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaInicio,
        (SELECT MAX(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaFin
      FROM AcademiaCursos c
      ORDER BY c.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/cursos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const rCurso = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT * FROM AcademiaCursos WHERE CursoAcademiaId=@id`);
    if (!rCurso.recordset[0]) return res.status(404).json({ error: 'Curso no encontrado' });
    const rSesiones = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT * FROM AcademiaSesiones WHERE CursoAcademiaId=@id ORDER BY NumeroSesion`);
    const rInscritos = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT * FROM AcademiaInscripciones WHERE CursoAcademiaId=@id AND Activo=1 ORDER BY NombreCompleto`);
    res.json({
      curso: rCurso.recordset[0],
      sesiones: rSesiones.recordset,
      inscritos: rInscritos.recordset,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/cursos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, Instructor, Modalidad, Ubicacion, Capacidad, PorcentajeMinAsistencia, Generacion, HorasPorSesion, TipoCurso, ImagenURL, Rama, Objetivo, Temario, sesiones } = req.body;
    const rCurso = await pool.request()
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('Instructor', sql.NVarChar, Instructor || null)
      .input('Modalidad', sql.NVarChar, Modalidad || 'Presencial')
      .input('Ubicacion', sql.NVarChar, Ubicacion || null)
      .input('Capacidad', sql.Int, Capacidad || 25)
      .input('PctMin', sql.Int, PorcentajeMinAsistencia || 75)
      .input('Generacion', sql.NVarChar, Generacion || null)
      .input('HorasPorSesion', sql.Decimal(5,1), HorasPorSesion != null ? Number(HorasPorSesion) : null)
      .input('TipoCurso', sql.NVarChar, TipoCurso || null)
      .input('ImagenURL', sql.NVarChar, ImagenURL || null)
      .input('Rama', sql.NVarChar, Rama || null)
      .input('Objetivo', sql.NVarChar, Objetivo || null)
      .input('Temario', sql.NVarChar, Temario || null)
      .input('CreadoPor', sql.NVarChar, req.usuario?.nombre || null)
      .query(`INSERT INTO AcademiaCursos (Nombre, Descripcion, Instructor, Modalidad, Ubicacion, Capacidad, PorcentajeMinAsistencia, Generacion, HorasPorSesion, TipoCurso, ImagenURL, Rama, Objetivo, Temario, CreadoPor)
              OUTPUT INSERTED.*
              VALUES (@Nombre, @Descripcion, @Instructor, @Modalidad, @Ubicacion, @Capacidad, @PctMin, @Generacion, @HorasPorSesion, @TipoCurso, @ImagenURL, @Rama, @Objetivo, @Temario, @CreadoPor)`);
    const curso = rCurso.recordset[0];
    if (Array.isArray(sesiones) && sesiones.length > 0) {
      for (let i = 0; i < sesiones.length; i++) {
        const s = sesiones[i];
        await pool.request()
          .input('CursoId', sql.Int, curso.CursoAcademiaId)
          .input('Num', sql.Int, i + 1)
          .input('Fecha', sql.Date, s.Fecha)
          .input('HoraInicio', sql.NVarChar, s.HoraInicio || null)
          .input('HoraFin', sql.NVarChar, s.HoraFin || null)
          .input('Ubicacion', sql.NVarChar, s.Ubicacion || null)
          .query(`INSERT INTO AcademiaSesiones (CursoAcademiaId, NumeroSesion, Fecha, HoraInicio, HoraFin, Ubicacion)
                  VALUES (@CursoId, @Num, @Fecha, @HoraInicio, @HoraFin, @Ubicacion)`);
      }
    }
    res.json(curso);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/cursos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, Instructor, Modalidad, Ubicacion, Capacidad, Estado, PorcentajeMinAsistencia, Generacion, HorasPorSesion, TipoCurso, Habilitado, ImagenURL, Rama, Objetivo, Temario } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('Instructor', sql.NVarChar, Instructor || null)
      .input('Modalidad', sql.NVarChar, Modalidad || 'Presencial')
      .input('Ubicacion', sql.NVarChar, Ubicacion || null)
      .input('Capacidad', sql.Int, Capacidad || 25)
      .input('Estado', sql.NVarChar, Estado || 'Activo')
      .input('PctMin', sql.Int, PorcentajeMinAsistencia || 75)
      .input('Generacion', sql.NVarChar, Generacion || null)
      .input('HorasPorSesion', sql.Decimal(5,1), HorasPorSesion != null ? Number(HorasPorSesion) : null)
      .input('TipoCurso', sql.NVarChar, TipoCurso || null)
      .input('Habilitado', sql.Bit, Habilitado != null ? (Habilitado ? 1 : 0) : 1)
      .input('ImagenURL', sql.NVarChar, ImagenURL || null)
      .input('Rama', sql.NVarChar, Rama || null)
      .input('Objetivo', sql.NVarChar, Objetivo || null)
      .input('Temario', sql.NVarChar, Temario || null)
      .query(`UPDATE AcademiaCursos SET Nombre=@Nombre, Descripcion=@Descripcion, Instructor=@Instructor,
              Modalidad=@Modalidad, Ubicacion=@Ubicacion, Capacidad=@Capacidad, Estado=@Estado,
              PorcentajeMinAsistencia=@PctMin, Generacion=@Generacion, HorasPorSesion=@HorasPorSesion,
              TipoCurso=@TipoCurso, Habilitado=@Habilitado, ImagenURL=@ImagenURL,
              Rama=@Rama, Objetivo=@Objetivo, Temario=@Temario
              WHERE CursoAcademiaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/academia/cursos/:id/habilitado', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Habilitado } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Habilitado', sql.Bit, Habilitado ? 1 : 0)
      .query(`UPDATE AcademiaCursos SET Habilitado=@Habilitado WHERE CursoAcademiaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/cursos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = req.params.id;
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM AcademiaAsistencias WHERE SesionId IN (SELECT SesionId FROM AcademiaSesiones WHERE CursoAcademiaId=@id)`);
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM AcademiaSesiones WHERE CursoAcademiaId=@id`);
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM AcademiaInscripciones WHERE CursoAcademiaId=@id`);
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM AcademiaCursos WHERE CursoAcademiaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/cursos/:id/sesiones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT s.*,
        (SELECT COUNT(*) FROM AcademiaAsistencias a WHERE a.SesionId=s.SesionId) AS Asistentes
      FROM AcademiaSesiones s WHERE s.CursoAcademiaId=@id ORDER BY s.NumeroSesion`);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/cursos/:id/sesiones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Fecha, HoraInicio, HoraFin, Ubicacion } = req.body;
    const rMax = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT ISNULL(MAX(NumeroSesion),0)+1 AS siguiente FROM AcademiaSesiones WHERE CursoAcademiaId=@id`);
    const num = rMax.recordset[0].siguiente;
    const r = await pool.request()
      .input('CursoId', sql.Int, req.params.id)
      .input('Num', sql.Int, num)
      .input('Fecha', sql.Date, Fecha)
      .input('HoraInicio', sql.NVarChar, HoraInicio || null)
      .input('HoraFin', sql.NVarChar, HoraFin || null)
      .input('Ubicacion', sql.NVarChar, Ubicacion || null)
      .query(`INSERT INTO AcademiaSesiones (CursoAcademiaId, NumeroSesion, Fecha, HoraInicio, HoraFin, Ubicacion)
              OUTPUT INSERTED.*
              VALUES (@CursoId, @Num, @Fecha, @HoraInicio, @HoraFin, @Ubicacion)`);
    res.json(r.recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/sesiones/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Fecha, HoraInicio, HoraFin, Ubicacion, Estado } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Fecha', sql.Date, Fecha)
      .input('HoraInicio', sql.NVarChar, HoraInicio || null)
      .input('HoraFin', sql.NVarChar, HoraFin || null)
      .input('Ubicacion', sql.NVarChar, Ubicacion || null)
      .input('Estado', sql.NVarChar, Estado || 'Programada')
      .query(`UPDATE AcademiaSesiones SET Fecha=@Fecha, HoraInicio=@HoraInicio, HoraFin=@HoraFin,
              Ubicacion=@Ubicacion, Estado=@Estado WHERE SesionId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/sesiones/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM AcademiaAsistencias WHERE SesionId=@id`);
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM AcademiaSesiones WHERE SesionId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/cursos/:id/inscritos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`
        SELECT i.*,
          (SELECT COUNT(*) FROM AcademiaAsistencias a
            INNER JOIN AcademiaSesiones s ON a.SesionId=s.SesionId
            WHERE s.CursoAcademiaId=@id AND a.InscripcionId=i.InscripcionId) AS SesionesAsistidas,
          (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=@id) AS TotalSesiones
        FROM AcademiaInscripciones i
        WHERE i.CursoAcademiaId=@id AND i.Activo=1
        ORDER BY i.NombreCompleto
      `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/academia/cursos/:id/convocar — envía invitación de calendario a todos los inscritos activos
app.post('/api/academia/cursos/:id/convocar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const cursoId = Number(req.params.id);

    // Obtener datos del curso
    const cRes = await pool.request().input('id', sql.Int, cursoId)
      .query(`SELECT * FROM dbo.AcademiaCursos WHERE CursoAcademiaId=@id`);
    if (!cRes.recordset.length) return res.status(404).json({ error: 'Curso no encontrado' });
    const curso = cRes.recordset[0];

    // Obtener sesiones del curso
    const sRes = await pool.request().input('id', sql.Int, cursoId)
      .query(`SELECT * FROM dbo.AcademiaSesiones WHERE CursoAcademiaId=@id ORDER BY Fecha, HoraInicio`);
    const sesiones = sRes.recordset;

    // Obtener inscritos activos con correo
    const iRes = await pool.request().input('id', sql.Int, cursoId)
      .query(`SELECT NombreCompleto, Correo FROM dbo.AcademiaInscripciones WHERE CursoAcademiaId=@id AND Activo=1 AND Correo IS NOT NULL AND Correo != ''`);
    const conCorreo = iRes.recordset;

    if (!GMAIL_USER || !GMAIL_APP_PASS) {
      return res.status(503).json({ error: 'Servidor de correo no configurado' });
    }
    if (conCorreo.length === 0) {
      return res.status(400).json({ error: 'Ningún participante activo tiene correo registrado' });
    }

    const cursoNombre = curso.Generacion ? `${curso.Nombre} — ${curso.Generacion}` : curso.Nombre;
    const icsContent = generarICS(sesiones, curso.Nombre, curso.Instructor, curso.Ubicacion);

    const sesionesHtml = sesiones.map(s => {
      const fecha = s.Fecha ? (s.Fecha.toISOString ? s.Fecha.toISOString().slice(0,10) : String(s.Fecha).slice(0,10)) : '';
      return `<li>Sesión ${s.NumeroSesion}: <strong>${fecha}</strong> ${s.HoraInicio || ''} - ${s.HoraFin || ''}</li>`;
    }).join('');

    let enviados = 0;
    const errores = [];
    for (const p of conCorreo) {
      try {
        await mailTransporter.sendMail({
          from: `"Academia UDAT" <${GMAIL_USER}>`,
          to: p.Correo,
          subject: `Convocatoria: ${cursoNombre}`,
          html: `
            <div style="font-family:Arial,sans-serif;max-width:600px">
              <h2 style="color:#1e3a5f">Convocatoria al curso</h2>
              <h3 style="margin:4px 0">${cursoNombre}</h3>
              <p>Estimado/a <strong>${p.NombreCompleto}</strong>,</p>
              <p>Queda convocado/a a participar en el curso indicado arriba.</p>
              <p><strong>Instructor:</strong> ${curso.Instructor || 'Por definir'}</p>
              <p><strong>Ubicación:</strong> ${curso.Ubicacion || 'Por definir'}</p>
              <p><strong>Modalidad:</strong> ${curso.Modalidad || '—'}</p>
              <p><strong>Sesiones programadas:</strong></p>
              <ul>${sesionesHtml || '<li>Sin sesiones programadas aún</li>'}</ul>
              <p style="color:#6b7280;font-size:13px">Abre el archivo adjunto .ics para agregar el curso a tu calendario.</p>
              <p>Favor de confirmar tu asistencia.</p>
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0">
              <p style="font-size:11px;color:#9ca3af">Este correo fue enviado desde el Sistema UDAT — Academia</p>
            </div>
          `,
          icalEvent: { filename: 'convocatoria.ics', method: 'REQUEST', content: icsContent },
        });
        enviados++;
      } catch (e) {
        errores.push(p.Correo);
      }
    }
    res.json({ ok: true, enviados, sinEnviar: errores, totalConCorreo: conCorreo.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/inscripciones/verificar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { CursoAcademiaId, participantes } = req.body;
    if (!Array.isArray(participantes) || participantes.length === 0) {
      return res.status(400).json({ error: 'Se requiere al menos un participante' });
    }
    const rCurso = await pool.request()
      .input('id', sql.Int, CursoAcademiaId)
      .query(`SELECT Nombre FROM AcademiaCursos WHERE CursoAcademiaId=@id`);
    if (!rCurso.recordset[0]) return res.status(404).json({ error: 'Curso no encontrado' });
    const nombreCurso = rCurso.recordset[0].Nombre;

    const bloqueados = [];
    const advertencias = [];
    const nuevos = [];

    for (const p of participantes) {
      const rPrev = await pool.request()
        .input('NumEmp', sql.NVarChar, p.NumeroEmpleado)
        .input('NombreCurso', sql.NVarChar, nombreCurso)
        .input('CursoActual', sql.Int, CursoAcademiaId)
        .query(`
          SELECT i.InscripcionId, i.CursoAcademiaId, i.FechaInscripcion, i.Activo,
            c.Nombre, c.Generacion,
            (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS TotalSesiones,
            (SELECT COUNT(*) FROM AcademiaAsistencias a
              INNER JOIN AcademiaSesiones s ON a.SesionId=s.SesionId
              WHERE s.CursoAcademiaId=c.CursoAcademiaId AND a.InscripcionId=i.InscripcionId) AS SesionesAsistidas
          FROM AcademiaInscripciones i
          INNER JOIN AcademiaCursos c ON c.CursoAcademiaId=i.CursoAcademiaId
          WHERE i.NumeroEmpleado=@NumEmp AND c.Nombre=@NombreCurso AND i.CursoAcademiaId<>@CursoActual AND i.Activo=1
          ORDER BY i.FechaInscripcion DESC
        `);

      const prevInscripciones = rPrev.recordset;
      const completado = prevInscripciones.find(r => r.TotalSesiones > 0 && r.SesionesAsistidas >= r.TotalSesiones);
      if (completado) {
        bloqueados.push({
          ...p,
          razon: `Completó "${nombreCurso}" en generación "${completado.Generacion || '-'}" (${completado.SesionesAsistidas}/${completado.TotalSesiones} sesiones)`,
          inscripcionPrevia: completado
        });
      } else {
        const activa = prevInscripciones.find(r => r.Activo === true || r.Activo === 1);
        if (activa) {
          const fecha = activa.FechaInscripcion ? new Date(activa.FechaInscripcion).toLocaleDateString('es-MX') : 'fecha desconocida';
          advertencias.push({
            ...p,
            razon: `Inscrito previamente en generación "${activa.Generacion || '-'}" el ${fecha} con ${activa.SesionesAsistidas}/${activa.TotalSesiones} asistencias`,
            inscripcionPreviaId: activa.InscripcionId,
            cursoAnteriorId: activa.CursoAcademiaId
          });
        } else {
          nuevos.push(p);
        }
      }
    }

    res.json({ bloqueados, advertencias, nuevos });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/inscripciones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { CursoAcademiaId, participantes, confirmarReinscripcion, inscripcionesPrevias } = req.body;
    if (!Array.isArray(participantes) || participantes.length === 0) {
      return res.status(400).json({ error: 'Se requiere al menos un participante' });
    }
    const rCap = await pool.request()
      .input('id', sql.Int, CursoAcademiaId)
      .query(`SELECT Capacidad, (SELECT COUNT(*) FROM AcademiaInscripciones WHERE CursoAcademiaId=@id AND Activo=1) AS Inscritos FROM AcademiaCursos WHERE CursoAcademiaId=@id`);
    const curso = rCap.recordset[0];
    if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
    const disponibles = curso.Capacidad - curso.Inscritos;
    if (participantes.length > disponibles) {
      return res.status(400).json({ error: `Solo hay ${disponibles} lugar(es) disponible(s)` });
    }

    if (confirmarReinscripcion && Array.isArray(inscripcionesPrevias)) {
      for (const prevId of inscripcionesPrevias) {
        await pool.request()
          .input('prevId', sql.Int, prevId)
          .query(`UPDATE AcademiaInscripciones SET Activo=0 WHERE InscripcionId=@prevId`);
      }
    }

    const inscritos = [];
    for (const p of participantes) {
      const existe = await pool.request()
        .input('CursoId', sql.Int, CursoAcademiaId)
        .input('NumEmp', sql.NVarChar, p.NumeroEmpleado)
        .query(`SELECT InscripcionId FROM AcademiaInscripciones WHERE CursoAcademiaId=@CursoId AND NumeroEmpleado=@NumEmp AND Activo=1`);
      if (existe.recordset.length > 0) continue;
      const r = await pool.request()
        .input('CursoId', sql.Int, CursoAcademiaId)
        .input('NumEmp', sql.NVarChar, p.NumeroEmpleado)
        .input('Nombre', sql.NVarChar, p.NombreCompleto)
        .input('Empresa', sql.NVarChar, p.Empresa || null)
        .input('Correo', sql.NVarChar, p.Correo || null)
        .input('Terminal', sql.NVarChar, p.Terminal || null)
        .input('Plaza', sql.NVarChar, p.Plaza || null)
        .input('Area', sql.NVarChar, p.Area || null)
        .input('InscritoPor', sql.NVarChar, req.usuario?.nombre || null)
        .query(`INSERT INTO AcademiaInscripciones (CursoAcademiaId, NumeroEmpleado, NombreCompleto, Empresa, Correo, Terminal, Plaza, Area, InscritoPor)
                OUTPUT INSERTED.*
                VALUES (@CursoId, @NumEmp, @Nombre, @Empresa, @Correo, @Terminal, @Plaza, @Area, @InscritoPor)`);
      inscritos.push(r.recordset[0]);
    }

    if (inscritos.length > 0) {
      const rCursoInfo = await pool.request()
        .input('cid', sql.Int, CursoAcademiaId)
        .query(`SELECT Nombre, Generacion, Instructor, Ubicacion FROM AcademiaCursos WHERE CursoAcademiaId=@cid`);
      const ci = rCursoInfo.recordset[0];
      const rSes = await pool.request()
        .input('cid', sql.Int, CursoAcademiaId)
        .query(`SELECT * FROM AcademiaSesiones WHERE CursoAcademiaId=@cid ORDER BY NumeroSesion`);
      if (ci && rSes.recordset.length > 0) {
        for (const p of participantes) {
          const correo = p.Correo || null;
          if (correo) {
            enviarInvitacionCurso(correo, ci.Nombre, ci.Generacion, rSes.recordset, ci.Instructor, ci.Ubicacion);
          }
        }
      }
    }

    res.json({ inscritos: inscritos.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/inscripciones/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`UPDATE AcademiaInscripciones SET Activo=0 WHERE InscripcionId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/cursos/:id/asistencias', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const cursoId = req.params.id;
    const rSesiones = await pool.request()
      .input('id', sql.Int, cursoId)
      .query(`SELECT * FROM AcademiaSesiones WHERE CursoAcademiaId=@id ORDER BY NumeroSesion`);
    const rInscritos = await pool.request()
      .input('id', sql.Int, cursoId)
      .query(`SELECT i.InscripcionId, i.CursoAcademiaId, i.NumeroEmpleado, i.NombreCompleto,
        i.FechaInscripcion, i.InscritoPor, i.Activo,
        ISNULL(NULLIF(i.Empresa,''), ISNULL(p.Empresa,'')) AS Empresa,
        ISNULL(NULLIF(i.Terminal,''), ISNULL(p.Terminal,'')) AS Terminal,
        ISNULL(NULLIF(i.Plaza,''), ISNULL(p.Plaza,'')) AS Plaza,
        ISNULL(NULLIF(i.Area,''), ISNULL(p.Area,'')) AS Area,
        ISNULL(NULLIF(i.Correo,''), ISNULL(p.CorreoElectronico,'')) AS Correo
      FROM AcademiaInscripciones i
      LEFT JOIN [biUDAT].[STG].[tPlantillaColaboradoresTrayecto] p
        ON p.NumeroEmpleado=i.NumeroEmpleado AND p.BActivo=1
      WHERE i.CursoAcademiaId=@id AND i.Activo=1
      ORDER BY i.NombreCompleto`);
    const rAsist = await pool.request()
      .input('id', sql.Int, cursoId)
      .query(`SELECT a.* FROM AcademiaAsistencias a
              INNER JOIN AcademiaSesiones s ON a.SesionId=s.SesionId
              WHERE s.CursoAcademiaId=@id`);
    const rCurso = await pool.request()
      .input('id', sql.Int, cursoId)
      .query(`SELECT PorcentajeMinAsistencia FROM AcademiaCursos WHERE CursoAcademiaId=@id`);
    res.json({
      sesiones: rSesiones.recordset,
      inscritos: rInscritos.recordset,
      asistencias: rAsist.recordset,
      porcentajeMin: rCurso.recordset[0]?.PorcentajeMinAsistencia || 75,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/historico', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT
        i.InscripcionId, i.NumeroEmpleado, i.NombreCompleto,
        ISNULL(NULLIF(i.Empresa,''), ISNULL(p.Empresa,'')) AS Empresa,
        ISNULL(NULLIF(i.Terminal,''), ISNULL(p.Terminal,'')) AS Terminal,
        ISNULL(NULLIF(i.Plaza,''), ISNULL(p.Plaza,'')) AS Plaza,
        ISNULL(NULLIF(i.Area,''), ISNULL(p.Area,'')) AS Area,
        ISNULL(NULLIF(i.Correo,''), ISNULL(p.CorreoElectronico,'')) AS Correo,
        c.CursoAcademiaId, c.Nombre AS CursoNombre, ISNULL(c.Generacion,'') AS Generacion,
        ISNULL(c.Instructor,'') AS Instructor, ISNULL(c.Modalidad,'') AS Modalidad,
        ISNULL(c.TipoCurso,'') AS TipoCurso,
        c.PorcentajeMinAsistencia,
        (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS TotalSesiones,
        (SELECT COUNT(*) FROM AcademiaAsistencias a
         INNER JOIN AcademiaSesiones s ON a.SesionId=s.SesionId
         WHERE a.InscripcionId=i.InscripcionId AND s.CursoAcademiaId=c.CursoAcademiaId) AS SesionesAsistidas,
        ISNULL(c.HorasPorSesion, 0) * 60 * (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS MinutosTotales,
        ISNULL(c.HorasPorSesion, 0) * 60 * (SELECT COUNT(*) FROM AcademiaAsistencias a INNER JOIN AcademiaSesiones s ON a.SesionId=s.SesionId WHERE a.InscripcionId=i.InscripcionId AND s.CursoAcademiaId=c.CursoAcademiaId) AS MinutosAsistidos,
        (SELECT MIN(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaInicio,
        (SELECT MAX(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaFin,
        i.FechaInscripcion, i.Activo AS InscripcionActiva
      FROM AcademiaInscripciones i
      INNER JOIN AcademiaCursos c ON i.CursoAcademiaId=c.CursoAcademiaId
      LEFT JOIN [biUDAT].[STG].[tPlantillaColaboradoresTrayecto] p
        ON p.NumeroEmpleado=i.NumeroEmpleado AND p.BActivo=1
      ORDER BY i.NombreCompleto, c.Nombre
    `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── UBITS ───────────────────────────────────────────────────────────────────
app.get('/api/academia/ubits', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(503).json({ error: 'Conexión a UDAT no disponible' });
    const [rUbits, rColabs] = await Promise.all([
      poolUDAT.request().query(`
        SELECT
          [Columna B]                  AS NumeroEmpleado,
          [Nombre]                     AS Nombre,
          [Apellido]                   AS Apellido,
          [Correo]                     AS Correo,
          [Cargo]                      AS Area,
          [Área corporativa]           AS AreaCorporativa,
          [Supervisor]                 AS Supervisor,
          [Nombre plan]                AS NombrePlan,
          [Nombre contenido]           AS NombreContenido,
          [Formato de contenido]       AS FormatoContenido,
          [EstadoAprendizaje]          AS EstadoAprendizaje,
          [Fecha de inicio]            AS FechaInicio,
          [Fecha de finalización]      AS FechaFin,
          [Fecha de asignación]        AS FechaAsignacion,
          [Horas estudiadas]           AS HorasEstudiadas,
          [% avance contenido]         AS PctAvance,
          [Intentos]                   AS Intentos,
          [Nota examen final]          AS NotaExamen,
          [Satisfacción del contenido] AS Satisfaccion,
          [Asignado]                   AS Asignado
        FROM [bi].[UbitsProgreso2026]
        ORDER BY [Nombre], [Apellido], [Nombre plan], [Nombre contenido]
      `),
      pool.request().query(`
        SELECT NumeroEmpleado, Empresa, Terminal
        FROM (
          SELECT NumeroEmpleado, Empresa, Terminal,
            ROW_NUMBER() OVER (PARTITION BY NumeroEmpleado ORDER BY FechaCarga DESC) AS rn
          FROM [biUDAT].[STG].[tPlantillaColaboradoresTrayecto]
          WHERE BActivo=1
        ) t
        WHERE rn = 1
      `),
    ]);
    const colabMap = {};
    rColabs.recordset.forEach(c => { colabMap[String(c.NumeroEmpleado)] = c; });
    const data = rUbits.recordset.map(r => ({
      ...r,
      Empresa:  colabMap[String(r.NumeroEmpleado)]?.Empresa  || '',
      Terminal: colabMap[String(r.NumeroEmpleado)]?.Terminal || '',
    }));
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── SOLICITUDES CATÁLOGO CURSOS ─────────────────────────────────────────────
app.get('/api/academia/solicitudes-catalogo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const esAprobador = ['admin', 'academia'].includes(req.usuario?.rol);
    let r;
    if (esAprobador) {
      r = await pool.request().query(`SELECT * FROM SolicitudesCatalogoCursos ORDER BY FechaSolicitud DESC`);
    } else {
      r = await pool.request()
        .input('quien', sql.NVarChar, req.usuario?.nombre || '')
        .query(`SELECT * FROM SolicitudesCatalogoCursos WHERE SolicitadoPor=@quien ORDER BY FechaSolicitud DESC`);
    }
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/solicitudes-catalogo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, TipoCurso, Horas, Costo, DuracionDefaultDias, Justificacion, Modalidad, FechaTentativa, NombreComercial, RazonSocial, RequiereConstancia, RequiereDC3 } = req.body;
    if (!Nombre?.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    const r = await pool.request()
      .input('Nombre',              sql.NVarChar(300),  Nombre)
      .input('Descripcion',         sql.NVarChar(500),  Descripcion || null)
      .input('TipoCurso',           sql.NVarChar(50),   TipoCurso || null)
      .input('Horas',               sql.Decimal(10,2),  Horas != null ? Number(Horas) : null)
      .input('Costo',               sql.Decimal(18,2),  Costo != null ? Number(Costo) : null)
      .input('DuracionDefaultDias', sql.Int,            DuracionDefaultDias != null ? Number(DuracionDefaultDias) : null)
      .input('Justificacion',       sql.NVarChar(1000), Justificacion || null)
      .input('Modalidad',           sql.NVarChar(50),   Modalidad || null)
      .input('FechaTentativa',      sql.Date,           FechaTentativa || null)
      .input('NombreComercial',     sql.NVarChar(300),  NombreComercial || null)
      .input('RazonSocial',         sql.NVarChar(300),  RazonSocial || null)
      .input('RequiereConstancia',  sql.Bit,            RequiereConstancia ? 1 : 0)
      .input('RequiereDC3',         sql.Bit,            RequiereDC3 ? 1 : 0)
      .input('SolicitadoPor',       sql.NVarChar(200),  req.usuario?.nombre || null)
      .query(`INSERT INTO SolicitudesCatalogoCursos
        (Nombre,Descripcion,TipoCurso,Horas,Costo,DuracionDefaultDias,Justificacion,Modalidad,FechaTentativa,NombreComercial,RazonSocial,RequiereConstancia,RequiereDC3,SolicitadoPor)
        OUTPUT INSERTED.*
        VALUES (@Nombre,@Descripcion,@TipoCurso,@Horas,@Costo,@DuracionDefaultDias,@Justificacion,@Modalidad,@FechaTentativa,@NombreComercial,@RazonSocial,@RequiereConstancia,@RequiereDC3,@SolicitadoPor)`);
    res.json(r.recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/solicitudes-catalogo/:id/aprobar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin', 'academia'].includes(req.usuario?.rol)) return res.status(403).json({ error: 'Sin permiso' });
    const id = Number(req.params.id);
    const rSol = await pool.request().input('id', sql.Int, id)
      .query(`SELECT * FROM SolicitudesCatalogoCursos WHERE SolicitudId=@id`);
    const s = rSol.recordset[0];
    if (!s) return res.status(404).json({ error: 'Solicitud no encontrada' });
    if (s.Estado !== 'Pendiente') return res.status(400).json({ error: 'La solicitud ya fue resuelta' });
    // Insertar en catálogo de cursos
    await pool.request()
      .input('Nombre',            sql.NVarChar, s.Nombre)
      .input('Descripcion',       sql.NVarChar, s.Descripcion || null)
      .input('TipoCurso',         sql.NVarChar, s.TipoCurso || null)
      .input('Horas',             sql.Decimal(10,2), s.Horas || null)
      .input('Costo',             sql.Decimal(18,2), s.Costo || null)
      .input('DuracionDefaultDias', sql.Int,    s.DuracionDefaultDias || null)
      .query(`INSERT INTO dbo.Cursos (Nombre,Descripcion,TipoCurso,Horas,Costo,DuracionDefaultDias,Activo)
              VALUES (@Nombre,@Descripcion,@TipoCurso,@Horas,@Costo,@DuracionDefaultDias,1)`);
    // Marcar solicitud como aprobada
    await pool.request()
      .input('id',         sql.Int,        id)
      .input('quien',      sql.NVarChar,   req.usuario?.nombre || null)
      .input('comentario', sql.NVarChar,   req.body?.Comentario || null)
      .query(`UPDATE SolicitudesCatalogoCursos SET Estado='Aprobado',ResueltoPor=@quien,FechaResolucion=GETDATE(),Comentario=@comentario WHERE SolicitudId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/solicitudes-catalogo/:id/rechazar', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    if (!['admin', 'academia'].includes(req.usuario?.rol)) return res.status(403).json({ error: 'Sin permiso' });
    const id = Number(req.params.id);
    const { Comentario } = req.body;
    await pool.request()
      .input('id',         sql.Int,      id)
      .input('quien',      sql.NVarChar, req.usuario?.nombre || null)
      .input('comentario', sql.NVarChar, Comentario || null)
      .query(`UPDATE SolicitudesCatalogoCursos SET Estado='Rechazado',ResueltoPor=@quien,FechaResolucion=GETDATE(),Comentario=@comentario WHERE SolicitudId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/solicitudes-catalogo/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = Number(req.params.id);
    await pool.request()
      .input('id', sql.Int, id)
      .query('DELETE FROM SolicitudesCatalogoCursos WHERE SolicitudId=@id');
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/calendario', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`
      SELECT
        s.SesionId, s.CursoAcademiaId, s.NumeroSesion,
        CONVERT(VARCHAR(10), s.Fecha, 23) AS Fecha,
        s.HoraInicio, s.HoraFin,
        ISNULL(s.Ubicacion, c.Ubicacion) AS Ubicacion,
        c.Nombre, ISNULL(c.Generacion,'') AS Generacion,
        ISNULL(c.Instructor,'') AS Instructor,
        c.Estado, ISNULL(c.Modalidad,'') AS Modalidad, c.Capacidad,
        (SELECT COUNT(*) FROM AcademiaInscripciones i
         WHERE i.CursoAcademiaId = c.CursoAcademiaId AND i.Activo = 1) AS Inscritos
      FROM AcademiaSesiones s
      JOIN AcademiaCursos c ON c.CursoAcademiaId = s.CursoAcademiaId
      ORDER BY s.Fecha, s.HoraInicio
    `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Catálogo público de cursos ──

app.get('/api/academia/catalogo-publico', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: 'No hay conexión SQL' });
    const rRamas = await pool.request().query(`SELECT * FROM CatalogoRamas WHERE Habilitado=1 ORDER BY Orden, Nombre`);
    const rCursos = await pool.request().query(`SELECT * FROM CatalogoCursos WHERE Habilitado=1 ORDER BY Rama, Orden, Nombre`);
    res.json({ ramas: rRamas.recordset, cursos: rCursos.recordset });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/catalogo', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const rRamas = await pool.request().query(`SELECT * FROM CatalogoRamas ORDER BY Orden, Nombre`);
    const rCursos = await pool.request().query(`SELECT * FROM CatalogoCursos ORDER BY Rama, Orden, Nombre`);
    res.json({ ramas: rRamas.recordset, cursos: rCursos.recordset });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/catalogo/ramas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, ImagenURL, Orden } = req.body;
    const r = await pool.request()
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('ImagenURL', sql.NVarChar, ImagenURL || null)
      .input('Orden', sql.Int, Orden || 0)
      .query(`INSERT INTO CatalogoRamas (Nombre, Descripcion, ImagenURL, Orden) OUTPUT INSERTED.* VALUES (@Nombre, @Descripcion, @ImagenURL, @Orden)`);
    res.json(r.recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/catalogo/ramas/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, ImagenURL, Orden, Habilitado } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('ImagenURL', sql.NVarChar, ImagenURL || null)
      .input('Orden', sql.Int, Orden || 0)
      .input('Habilitado', sql.Bit, Habilitado != null ? (Habilitado ? 1 : 0) : 1)
      .query(`UPDATE CatalogoRamas SET Nombre=@Nombre, Descripcion=@Descripcion, ImagenURL=@ImagenURL, Orden=@Orden, Habilitado=@Habilitado WHERE RamaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/catalogo/ramas/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM CatalogoRamas WHERE RamaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/catalogo/cursos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, Rama, Niveles, Temario, Modalidad, Horas, NumeroSesiones, TipoCurso, Orden } = req.body;
    const r = await pool.request()
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('Rama', sql.NVarChar, Rama || null)
      .input('Niveles', sql.NVarChar, Niveles || null)
      .input('Temario', sql.NVarChar, Temario || null)
      .input('Modalidad', sql.NVarChar, Modalidad || 'Presencial')
      .input('Horas', sql.Decimal(10,2), Horas || null)
      .input('NumeroSesiones', sql.Int, NumeroSesiones || null)
      .input('TipoCurso', sql.NVarChar, TipoCurso || 'Interno')
      .input('Orden', sql.Int, Orden || 0)
      .query(`INSERT INTO CatalogoCursos (Nombre, Descripcion, Rama, Niveles, Temario, Modalidad, Horas, NumeroSesiones, TipoCurso, Orden)
              OUTPUT INSERTED.* VALUES (@Nombre, @Descripcion, @Rama, @Niveles, @Temario, @Modalidad, @Horas, @NumeroSesiones, @TipoCurso, @Orden)`);
    res.json(r.recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/academia/catalogo/cursos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { Nombre, Descripcion, Rama, Niveles, Temario, Modalidad, Horas, NumeroSesiones, TipoCurso, Orden, Habilitado } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Descripcion', sql.NVarChar, Descripcion || null)
      .input('Rama', sql.NVarChar, Rama || null)
      .input('Niveles', sql.NVarChar, Niveles || null)
      .input('Temario', sql.NVarChar, Temario || null)
      .input('Modalidad', sql.NVarChar, Modalidad || 'Presencial')
      .input('Horas', sql.Decimal(10,2), Horas || null)
      .input('NumeroSesiones', sql.Int, NumeroSesiones || null)
      .input('TipoCurso', sql.NVarChar, TipoCurso || 'Interno')
      .input('Orden', sql.Int, Orden || 0)
      .input('Habilitado', sql.Bit, Habilitado != null ? (Habilitado ? 1 : 0) : 1)
      .query(`UPDATE CatalogoCursos SET Nombre=@Nombre, Descripcion=@Descripcion, Rama=@Rama, Niveles=@Niveles,
              Temario=@Temario, Modalidad=@Modalidad, Horas=@Horas, NumeroSesiones=@NumeroSesiones,
              TipoCurso=@TipoCurso, Orden=@Orden, Habilitado=@Habilitado WHERE CatalogoCursoId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academia/catalogo/cursos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM CatalogoCursos WHERE CatalogoCursoId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Portal público: cursos disponibles para auto-inscripción ──
app.get('/api/academia/cursos-publicos', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: 'No hay conexión SQL' });
    const r = await pool.request().query(`
      SELECT c.CursoAcademiaId, c.Nombre, c.Descripcion, c.Instructor, c.Modalidad,
             c.Ubicacion, c.Capacidad, c.Estado, c.Generacion, c.HorasPorSesion, c.TipoCurso, c.ImagenURL,
             c.Rama, c.Objetivo, c.Temario,
             (SELECT COUNT(*) FROM AcademiaInscripciones i WHERE i.CursoAcademiaId=c.CursoAcademiaId AND i.Activo=1) AS Inscritos,
             (SELECT COUNT(*) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS TotalSesiones,
             (SELECT MIN(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaInicio,
             (SELECT MAX(Fecha) FROM AcademiaSesiones s WHERE s.CursoAcademiaId=c.CursoAcademiaId) AS FechaFin
      FROM AcademiaCursos c
      WHERE c.Habilitado=1 AND c.Estado='Activo'
      ORDER BY c.FechaCreacion DESC
    `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/auto-inscripcion', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: 'No hay conexión SQL' });
    const { CursoAcademiaId, NumeroEmpleado } = req.body;
    if (!CursoAcademiaId || !NumeroEmpleado) return res.status(400).json({ error: 'Faltan datos' });

    const rCurso = await pool.request()
      .input('id', sql.Int, CursoAcademiaId)
      .query(`SELECT c.*, (SELECT COUNT(*) FROM AcademiaInscripciones WHERE CursoAcademiaId=@id AND Activo=1) AS Inscritos FROM AcademiaCursos c WHERE c.CursoAcademiaId=@id`);
    const curso = rCurso.recordset[0];
    if (!curso) return res.status(404).json({ error: 'Curso no encontrado' });
    if (!curso.Habilitado || curso.Estado !== 'Activo') return res.status(400).json({ error: 'Este curso no está disponible' });
    if (curso.Inscritos >= curso.Capacidad) return res.status(400).json({ error: 'No hay lugares disponibles' });

    const rExiste = await pool.request()
      .input('cid', sql.Int, CursoAcademiaId)
      .input('num', sql.NVarChar, NumeroEmpleado)
      .query(`SELECT InscripcionId FROM AcademiaInscripciones WHERE CursoAcademiaId=@cid AND NumeroEmpleado=@num AND Activo=1`);
    if (rExiste.recordset.length > 0) return res.status(400).json({ error: 'Ya estás inscrito en este curso' });

    let emp = null;
    const rEmp1 = await pool.request()
      .input('num', sql.NVarChar, NumeroEmpleado)
      .query(`SELECT TOP 1 NumeroEmpleado, NombreCompleto, Empresa, Correo FROM MatrizColaboradores WHERE NumeroEmpleado=@num`);
    emp = rEmp1.recordset[0] || null;
    if (!emp) {
      const rEmp2 = await pool.request()
        .input('num', sql.NVarChar, NumeroEmpleado)
        .query(`SELECT TOP 1 NumeroEmpleado, NombreCompleto, Empresa, CorreoElectronico AS Correo FROM Empleados WHERE NumeroEmpleado=@num`);
      emp = rEmp2.recordset[0] || null;
    }
    if (!emp) return res.status(404).json({ error: 'Número de empleado no encontrado' });

    const rIns = await pool.request()
      .input('CursoId', sql.Int, CursoAcademiaId)
      .input('NumEmp', sql.NVarChar, emp.NumeroEmpleado)
      .input('Nombre', sql.NVarChar, (emp.NombreCompleto || '').trim())
      .input('Empresa', sql.NVarChar, emp.Empresa || null)
      .input('Correo', sql.NVarChar, emp.Correo || null)
      .input('InscritoPor', sql.NVarChar, 'Auto-inscripción')
      .query(`INSERT INTO AcademiaInscripciones (CursoAcademiaId, NumeroEmpleado, NombreCompleto, Empresa, Correo, InscritoPor)
              OUTPUT INSERTED.*
              VALUES (@CursoId, @NumEmp, @Nombre, @Empresa, @Correo, @InscritoPor)`);

    const inscripcion = rIns.recordset[0];

    if (emp.Correo) {
      const rSes = await pool.request()
        .input('cid', sql.Int, CursoAcademiaId)
        .query(`SELECT * FROM AcademiaSesiones WHERE CursoAcademiaId=@cid ORDER BY NumeroSesion`);
      if (rSes.recordset.length > 0) {
        enviarInvitacionCurso(emp.Correo, curso.Nombre, curso.Generacion, rSes.recordset, curso.Instructor, curso.Ubicacion);
      }
    }

    res.json({ ok: true, nombre: emp.NombreCompleto.trim(), curso: curso.Nombre });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/asistencia-qr', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: 'No hay conexión SQL' });
    const { sesionId, numeroEmpleado, firma } = req.body;
    if (!sesionId || !numeroEmpleado) return res.status(400).json({ error: 'Faltan datos' });
    const rSesion = await pool.request()
      .input('sid', sql.Int, sesionId)
      .query(`SELECT s.*, c.Nombre AS CursoNombre FROM AcademiaSesiones s
              INNER JOIN AcademiaCursos c ON s.CursoAcademiaId=c.CursoAcademiaId
              WHERE s.SesionId=@sid`);
    const sesion = rSesion.recordset[0];
    if (!sesion) return res.status(404).json({ error: 'Sesión no encontrada' });
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Monterrey' });
    const fechaSesion = new Date(sesion.Fecha).toISOString().split('T')[0];
    if (hoy !== fechaSesion) {
      return res.status(400).json({ error: 'La fecha de la sesión no coincide con hoy' });
    }
    const rInscripcion = await pool.request()
      .input('cursoId', sql.Int, sesion.CursoAcademiaId)
      .input('numEmp', sql.NVarChar, numeroEmpleado)
      .query(`SELECT * FROM AcademiaInscripciones WHERE CursoAcademiaId=@cursoId AND NumeroEmpleado=@numEmp AND Activo=1`);
    const inscripcion = rInscripcion.recordset[0];
    if (!inscripcion) return res.status(400).json({ error: 'No estás inscrito en este curso' });
    const rYa = await pool.request()
      .input('sid', sql.Int, sesionId)
      .input('iid', sql.Int, inscripcion.InscripcionId)
      .query(`SELECT AsistenciaId FROM AcademiaAsistencias WHERE SesionId=@sid AND InscripcionId=@iid`);
    if (rYa.recordset.length > 0) {
      return res.json({ ok: true, mensaje: 'Asistencia ya registrada previamente', participante: inscripcion.NombreCompleto, curso: sesion.CursoNombre });
    }
    await pool.request()
      .input('sid', sql.Int, sesionId)
      .input('iid', sql.Int, inscripcion.InscripcionId)
      .input('firma', sql.NVarChar, firma || null)
      .query(`INSERT INTO AcademiaAsistencias (SesionId, InscripcionId, Firma) VALUES (@sid, @iid, @firma)`);
    res.json({ ok: true, mensaje: 'Asistencia registrada correctamente', participante: inscripcion.NombreCompleto, curso: sesion.CursoNombre });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/validar-empleado', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: 'No hay conexión SQL' });
    const { sesionId, numeroEmpleado } = req.query;
    if (!sesionId || !numeroEmpleado) return res.status(400).json({ error: 'Faltan datos' });
    const rSesion = await pool.request()
      .input('sid', sql.Int, sesionId)
      .query(`SELECT s.*, c.Nombre AS CursoNombre FROM AcademiaSesiones s
              INNER JOIN AcademiaCursos c ON s.CursoAcademiaId=c.CursoAcademiaId
              WHERE s.SesionId=@sid`);
    const sesion = rSesion.recordset[0];
    if (!sesion) return res.status(404).json({ error: 'Sesión no encontrada' });
    const rInsc = await pool.request()
      .input('cursoId', sql.Int, sesion.CursoAcademiaId)
      .input('numEmp', sql.NVarChar, numeroEmpleado)
      .query(`SELECT * FROM AcademiaInscripciones WHERE CursoAcademiaId=@cursoId AND NumeroEmpleado=@numEmp AND Activo=1`);
    const inscripcion = rInsc.recordset[0];
    if (!inscripcion) return res.status(404).json({ error: 'No inscrito en este curso' });
    res.json({
      NombreCompleto: inscripcion.NombreCompleto,
      NumeroEmpleado: inscripcion.NumeroEmpleado,
      Empresa: inscripcion.Empresa,
      Correo: inscripcion.Correo,
      CursoNombre: sesion.CursoNombre,
      Sesion: sesion.NumeroSesion,
      FechaSesion: sesion.Fecha,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academia/asistencia-manual', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { sesionId, inscripcionId, presente } = req.body;
    if (presente) {
      const rYa = await pool.request()
        .input('sid', sql.Int, sesionId)
        .input('iid', sql.Int, inscripcionId)
        .query(`SELECT AsistenciaId FROM AcademiaAsistencias WHERE SesionId=@sid AND InscripcionId=@iid`);
      if (rYa.recordset.length === 0) {
        await pool.request()
          .input('sid', sql.Int, sesionId)
          .input('iid', sql.Int, inscripcionId)
          .query(`INSERT INTO AcademiaAsistencias (SesionId, InscripcionId, MetodoRegistro) VALUES (@sid, @iid, 'Manual')`);
      }
    } else {
      await pool.request()
        .input('sid', sql.Int, sesionId)
        .input('iid', sql.Int, inscripcionId)
        .query(`DELETE FROM AcademiaAsistencias WHERE SesionId=@sid AND InscripcionId=@iid`);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academia/buscar-empleados', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { q } = req.query;
    if (!q || q.length < 2) return res.json([]);
    const r = await pool.request()
      .input('q', sql.NVarChar, `%${q}%`)
      .query(`SELECT TOP 20 NumeroEmpleado, NombreCompleto, Empresa, Correo
              FROM MatrizColaboradores
              WHERE NombreCompleto LIKE @q OR NumeroEmpleado LIKE @q OR Correo LIKE @q
              ORDER BY NombreCompleto`);
    if (r.recordset.length === 0) {
      const r2 = await pool.request()
        .input('q', sql.NVarChar, `%${q}%`)
        .query(`SELECT TOP 20 NumeroEmpleado, NombreCompleto, Empresa, CorreoElectronico AS Correo
                FROM Empleados
                WHERE NombreCompleto LIKE @q OR NumeroEmpleado LIKE @q OR CorreoElectronico LIKE @q
                ORDER BY NombreCompleto`);
      return res.json(r2.recordset);
    }
    res.json(r.recordset);
  } catch (e) {
    try {
      const r2 = await pool.request()
        .input('q', sql.NVarChar, `%${req.query.q}%`)
        .query(`SELECT TOP 20 NumeroEmpleado, NombreCompleto, Empresa, CorreoElectronico AS Correo
                FROM Empleados
                WHERE NombreCompleto LIKE @q OR NumeroEmpleado LIKE @q OR CorreoElectronico LIKE @q
                ORDER BY NombreCompleto`);
      res.json(r2.recordset);
    } catch (e2) {
      res.status(500).json({ error: e2.message });
    }
  }
});

// ─── 5S ─────────────────────────────────────────────────────────────────────

// Lógica de acción recomendada
function calcularAccionRecomendada(clasificacion, frecuencia, estado) {
  if (clasificacion === 'innecesario') return 'eliminar';
  if (clasificacion === 'dudoso') return 'red_tag';
  if (estado === 'funciona') return 'mantener';
  if (estado === 'no_funciona') return 'eliminar';
  if (estado === 'necesita_reparacion') return 'reparar';
  return 'mantener';
}

// ── Proyectos ──
app.get('/api/cincos/proyectos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const todos = req.query.todos === '1';
    const where = todos ? '1=1' : 'Activo=1';
    const r = await pool.request().query(`SELECT * FROM CincoS_Proyectos WHERE ${where} ORDER BY FechaCreacion DESC`);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/cincos/proyectos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { empresa, gerente, encargado, terminales } = req.body;
    const r = await pool.request()
      .input('empresa', sql.NVarChar, empresa)
      .input('gerente', sql.NVarChar, gerente || null)
      .input('encargado', sql.NVarChar, encargado || null)
      .query(`INSERT INTO CincoS_Proyectos (Empresa, Gerente, Encargado) OUTPUT INSERTED.ProyectoId VALUES (@empresa, @gerente, @encargado)`);
    const proyectoId = r.recordset[0].ProyectoId;
    if (terminales && terminales.length) {
      for (const t of terminales) {
        const tr = await pool.request()
          .input('pid', sql.Int, proyectoId)
          .input('nombre', sql.NVarChar, t.nombre)
          .query(`INSERT INTO CincoS_Terminales (ProyectoId, Nombre) OUTPUT INSERTED.TerminalId VALUES (@pid, @nombre)`);
        const terminalId = tr.recordset[0].TerminalId;
        if (t.areas && t.areas.length) {
          for (const a of t.areas) {
            await pool.request()
              .input('tid', sql.Int, terminalId)
              .input('nombre', sql.NVarChar, a.nombre)
              .input('champion', sql.NVarChar, a.champion || null)
              .input('championId', sql.Int, a.championId || null)
              .query(`INSERT INTO CincoS_Areas (TerminalId, Nombre, Champion, ChampionId) VALUES (@tid, @nombre, @champion, @championId)`);
          }
        }
      }
    }
    res.json({ ProyectoId: proyectoId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/cincos/proyectos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = parseInt(req.params.id);
    const p = await pool.request().input('id', sql.Int, id)
      .query(`SELECT * FROM CincoS_Proyectos WHERE ProyectoId=@id`);
    if (!p.recordset.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    const t = await pool.request().input('id', sql.Int, id)
      .query(`SELECT * FROM CincoS_Terminales WHERE ProyectoId=@id AND Activo=1`);
    const terminales = [];
    for (const term of t.recordset) {
      const a = await pool.request().input('tid', sql.Int, term.TerminalId)
        .query(`SELECT * FROM CincoS_Areas WHERE TerminalId=@tid AND Activo=1`);
      terminales.push({ ...term, areas: a.recordset });
    }
    res.json({ ...p.recordset[0], terminales });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Áreas de un proyecto ──
app.get('/api/cincos/proyectos/:id/areas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const userId = req.usuario.id;
    const rol = (req.usuario.rol || '').toLowerCase();
    const esAdmin = ['admin', 'administrador', 'lean'].includes(rol);
    const request = pool.request().input('id', sql.Int, parseInt(req.params.id));
    let where = 't.ProyectoId = @id AND a.Activo=1 AND t.Activo=1';
    if (!esAdmin) {
      where += ' AND a.ChampionId = @uid';
      request.input('uid', sql.Int, userId);
    }
    const r = await request
      .query(`SELECT a.AreaId, a.Nombre AS Area, a.Champion, a.ChampionId, t.Nombre AS Terminal, t.TerminalId
              FROM CincoS_Areas a
              JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
              WHERE ${where}
              ORDER BY t.Nombre, a.Nombre`);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Editar proyecto completo ──
app.put('/api/cincos/proyectos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const proyectoId = parseInt(req.params.id);
    const { empresa, gerente, encargado, terminales } = req.body;

    await pool.request()
      .input('id', sql.Int, proyectoId)
      .input('empresa', sql.NVarChar, empresa)
      .input('gerente', sql.NVarChar, gerente || null)
      .input('encargado', sql.NVarChar, encargado || null)
      .query(`UPDATE CincoS_Proyectos SET Empresa=@empresa, Gerente=@gerente, Encargado=@encargado WHERE ProyectoId=@id`);

    if (terminales && terminales.length) {
      // Get existing terminal and area IDs
      const existingTerminals = await pool.request().input('pid', sql.Int, proyectoId)
        .query(`SELECT TerminalId FROM CincoS_Terminales WHERE ProyectoId=@pid AND Activo=1`);
      const existingTermIds = new Set(existingTerminals.recordset.map(t => t.TerminalId));

      const sentTermIds = new Set();
      for (const t of terminales) {
        if (t.terminalId) {
          // Update existing terminal
          sentTermIds.add(t.terminalId);
          await pool.request()
            .input('tid', sql.Int, t.terminalId)
            .input('nombre', sql.NVarChar, t.nombre)
            .query(`UPDATE CincoS_Terminales SET Nombre=@nombre WHERE TerminalId=@tid`);

          const existingAreas = await pool.request().input('tid', sql.Int, t.terminalId)
            .query(`SELECT AreaId FROM CincoS_Areas WHERE TerminalId=@tid AND Activo=1`);
          const existingAreaIds = new Set(existingAreas.recordset.map(a => a.AreaId));
          const sentAreaIds = new Set();

          if (t.areas && t.areas.length) {
            for (const a of t.areas) {
              if (a.areaId) {
                sentAreaIds.add(a.areaId);
                await pool.request()
                  .input('aid', sql.Int, a.areaId)
                  .input('nombre', sql.NVarChar, a.nombre)
                  .input('champion', sql.NVarChar, a.champion || null)
                  .input('championId', sql.Int, a.championId || null)
                  .query(`UPDATE CincoS_Areas SET Nombre=@nombre, Champion=@champion, ChampionId=@championId WHERE AreaId=@aid`);
              } else {
                await pool.request()
                  .input('tid', sql.Int, t.terminalId)
                  .input('nombre', sql.NVarChar, a.nombre)
                  .input('champion', sql.NVarChar, a.champion || null)
                  .input('championId', sql.Int, a.championId || null)
                  .query(`INSERT INTO CincoS_Areas (TerminalId, Nombre, Champion, ChampionId) VALUES (@tid, @nombre, @champion, @championId)`);
              }
            }
          }
          // Soft-delete removed areas
          for (const id of existingAreaIds) {
            if (!sentAreaIds.has(id)) {
              await pool.request().input('aid', sql.Int, id).query(`UPDATE CincoS_Areas SET Activo=0 WHERE AreaId=@aid`);
            }
          }
        } else {
          // New terminal
          const tr = await pool.request()
            .input('pid', sql.Int, proyectoId)
            .input('nombre', sql.NVarChar, t.nombre)
            .query(`INSERT INTO CincoS_Terminales (ProyectoId, Nombre) OUTPUT INSERTED.TerminalId VALUES (@pid, @nombre)`);
          const newTid = tr.recordset[0].TerminalId;
          sentTermIds.add(newTid);
          if (t.areas && t.areas.length) {
            for (const a of t.areas) {
              await pool.request()
                .input('tid', sql.Int, newTid)
                .input('nombre', sql.NVarChar, a.nombre)
                .input('champion', sql.NVarChar, a.champion || null)
                .input('championId', sql.Int, a.championId || null)
                .query(`INSERT INTO CincoS_Areas (TerminalId, Nombre, Champion, ChampionId) VALUES (@tid, @nombre, @champion, @championId)`);
            }
          }
        }
      }
      // Soft-delete removed terminals
      for (const id of existingTermIds) {
        if (!sentTermIds.has(id)) {
          await pool.request().input('tid', sql.Int, id).query(`UPDATE CincoS_Terminales SET Activo=0 WHERE TerminalId=@tid`);
          await pool.request().input('tid', sql.Int, id).query(`UPDATE CincoS_Areas SET Activo=0 WHERE TerminalId=@tid`);
        }
      }
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Activar/Desactivar proyecto ──
app.patch('/api/cincos/proyectos/:id/toggle', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = parseInt(req.params.id);
    const r = await pool.request().input('id', sql.Int, id)
      .query(`UPDATE CincoS_Proyectos SET Activo = CASE WHEN Activo=1 THEN 0 ELSE 1 END OUTPUT INSERTED.Activo WHERE ProyectoId=@id`);
    if (!r.recordset.length) return res.status(404).json({ error: 'Proyecto no encontrado' });
    res.json({ ok: true, activo: r.recordset[0].Activo });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Eliminar proyecto (soft-delete completo) ──
app.delete('/api/cincos/proyectos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = parseInt(req.params.id);
    await pool.request().input('id', sql.Int, id)
      .query(`UPDATE CincoS_Proyectos SET Activo=0 WHERE ProyectoId=@id`);
    await pool.request().input('id', sql.Int, id)
      .query(`UPDATE CincoS_Terminales SET Activo=0 WHERE ProyectoId=@id`);
    await pool.request().input('id', sql.Int, id)
      .query(`UPDATE a SET a.Activo=0 FROM CincoS_Areas a JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Proyecto asignado a un champion (por UsuarioId) ──
app.get('/api/cincos/mi-proyecto', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const userId = req.usuario.id;
    const r = await pool.request().input('uid', sql.Int, userId)
      .query(`SELECT DISTINCT p.*
              FROM CincoS_Proyectos p
              JOIN CincoS_Terminales t ON p.ProyectoId = t.ProyectoId
              JOIN CincoS_Areas a ON t.TerminalId = a.TerminalId
              WHERE a.ChampionId = @uid AND p.Activo=1 AND t.Activo=1 AND a.Activo=1`);
    if (r.recordset.length) return res.json(r.recordset[0]);
    // Fallback: return first project (admin)
    const all = await pool.request().query(`SELECT TOP 1 * FROM CincoS_Proyectos WHERE Activo=1 ORDER BY FechaCreacion DESC`);
    res.json(all.recordset[0] || null);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Lista simple de usuarios (para selector champion) ──
app.get('/api/cincos/usuarios', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const r = await pool.request().query(`SELECT UsuarioId, Nombre, Correo FROM dbo.Usuarios WHERE Activo=1 ORDER BY Nombre`);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Elementos ──
app.get('/api/cincos/elementos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { areaId, proyectoId } = req.query;
    const userId = req.usuario.id;
    const rol = (req.usuario.rol || '').toLowerCase();
    const esAdmin = ['admin', 'administrador', 'lean'].includes(rol);
    let q = `SELECT e.*, a.Nombre AS Area, t.Nombre AS Terminal
             FROM CincoS_Elementos e
             JOIN CincoS_Areas a ON e.AreaId = a.AreaId
             JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId`;
    const championFilter = esAdmin ? '' : ' AND a.ChampionId = @uid';
    if (areaId) {
      q += ` WHERE e.AreaId = @areaId` + championFilter;
      const request = pool.request().input('areaId', sql.Int, parseInt(areaId));
      if (!esAdmin) request.input('uid', sql.Int, userId);
      const r = await request.query(q + ' ORDER BY e.FechaRegistro DESC');
      return res.json(r.recordset);
    }
    if (proyectoId) {
      q += ` WHERE t.ProyectoId = @pid` + championFilter;
      const request = pool.request().input('pid', sql.Int, parseInt(proyectoId));
      if (!esAdmin) request.input('uid', sql.Int, userId);
      const r = await request.query(q + ' ORDER BY e.FechaRegistro DESC');
      return res.json(r.recordset);
    }
    res.json([]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/cincos/elementos', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { areaId, nombre, foto, cantidad, clasificacion, frecuenciaUso, estado, accionManual, fechaCompromiso } = req.body;
    const accionRecomendada = calcularAccionRecomendada(clasificacion, frecuenciaUso, estado);
    const accionFinal = accionManual || accionRecomendada;
    const r = await pool.request()
      .input('areaId', sql.Int, areaId)
      .input('nombre', sql.NVarChar, nombre)
      .input('foto', sql.NVarChar, foto || null)
      .input('cantidad', sql.Int, cantidad || 1)
      .input('clasificacion', sql.VarChar, clasificacion)
      .input('frecuencia', sql.VarChar, frecuenciaUso || '')
      .input('estado', sql.VarChar, estado || '')
      .input('accion', sql.VarChar, accionRecomendada)
      .input('accionManual', sql.VarChar, accionManual || null)
      .input('registradoPor', sql.NVarChar, req.usuario.nombre || req.usuario.correo)
      .query(`INSERT INTO CincoS_Elementos (AreaId, Nombre, Foto, Cantidad, Clasificacion, FrecuenciaUso, Estado, AccionRecomendada, AccionManual, RegistradoPor)
              OUTPUT INSERTED.*
              VALUES (@areaId, @nombre, @foto, @cantidad, @clasificacion, @frecuencia, @estado, @accion, @accionManual, @registradoPor)`);
    const elemento = r.recordset[0];
    // Crear acción basada en la selección manual del Champion
    if (accionManual && accionManual !== 'mantener') {
      const desc = accionManual === 'eliminar' ? `Eliminar: ${nombre}`
        : accionManual === 'reparar' ? `Reparar: ${nombre}`
        : `Red Tag: ${nombre}`;
      const accionReq = pool.request()
        .input('eid', sql.Int, elemento.ElementoId)
        .input('tipo', sql.VarChar, accionManual)
        .input('desc', sql.NVarChar, desc);
      if (accionManual === 'red_tag' && fechaCompromiso) {
        accionReq.input('fecha', sql.Date, fechaCompromiso);
        await accionReq.query(`INSERT INTO CincoS_Acciones (ElementoId, Tipo, Descripcion, FechaCompromiso)
                               OUTPUT INSERTED.AccionId VALUES (@eid, @tipo, @desc, @fecha)`);
        // Crear notificaciones de recordatorio para red tags
        const accionResult = accionReq;
        const areaInfo = await pool.request().input('areaId', sql.Int, areaId)
          .query(`SELECT a.ChampionId FROM CincoS_Areas a WHERE a.AreaId=@areaId`);
        const championId = areaInfo.recordset[0]?.ChampionId;
        if (championId) {
          const fc = new Date(fechaCompromiso);
          const hoy = new Date();
          const diffDays = Math.round((fc - hoy) / (1000 * 60 * 60 * 24));
          // Notificación inmediata
          await pool.request()
            .input('uid', sql.Int, championId)
            .input('titulo', sql.NVarChar, `Red Tag asignado: ${nombre}`)
            .input('msg', sql.NVarChar, `Se registró "${nombre}" como Red Tag con fecha compromiso ${fechaCompromiso}. Requiere evaluación.`)
            .query(`INSERT INTO CincoS_Notificaciones (UsuarioId, Titulo, Mensaje) VALUES (@uid, @titulo, @msg)`);
        }
      } else {
        await accionReq.query(`INSERT INTO CincoS_Acciones (ElementoId, Tipo, Descripcion) VALUES (@eid, @tipo, @desc)`);
      }
    }
    res.json(elemento);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/cincos/elementos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { nombre, foto, cantidad, clasificacion, frecuenciaUso, estado, accionManual, fechaCompromiso } = req.body;
    const accion = calcularAccionRecomendada(clasificacion, frecuenciaUso, estado);
    await pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .input('nombre', sql.NVarChar, nombre)
      .input('foto', sql.NVarChar, foto || null)
      .input('cantidad', sql.Int, cantidad || 1)
      .input('clasificacion', sql.VarChar, clasificacion)
      .input('frecuencia', sql.VarChar, frecuenciaUso || '')
      .input('estado', sql.VarChar, estado || '')
      .input('accion', sql.VarChar, accion)
      .input('accionManual', sql.VarChar, accionManual || null)
      .query(`UPDATE CincoS_Elementos SET Nombre=@nombre, Foto=@foto, Cantidad=@cantidad,
              Clasificacion=@clasificacion, FrecuenciaUso=@frecuencia, Estado=@estado,
              AccionRecomendada=@accion, AccionManual=@accionManual
              WHERE ElementoId=@id`);
    // Actualizar acción existente o crear nueva
    const id = parseInt(req.params.id);
    if (accionManual && accionManual !== 'mantener') {
      const existing = await pool.request().input('eid', sql.Int, id)
        .query(`SELECT AccionId FROM CincoS_Acciones WHERE ElementoId=@eid`);
      if (existing.recordset.length) {
        const updReq = pool.request()
          .input('aid', sql.Int, existing.recordset[0].AccionId)
          .input('tipo', sql.VarChar, accionManual)
          .input('desc', sql.NVarChar, `${accionManual === 'eliminar' ? 'Eliminar' : accionManual === 'reparar' ? 'Reparar' : 'Red Tag'}: ${nombre}`);
        if (accionManual === 'red_tag' && fechaCompromiso) {
          updReq.input('fecha', sql.Date, fechaCompromiso);
          await updReq.query(`UPDATE CincoS_Acciones SET Tipo=@tipo, Descripcion=@desc, FechaCompromiso=@fecha WHERE AccionId=@aid`);
        } else {
          await updReq.query(`UPDATE CincoS_Acciones SET Tipo=@tipo, Descripcion=@desc WHERE AccionId=@aid`);
        }
      } else {
        const insReq = pool.request()
          .input('eid', sql.Int, id)
          .input('tipo', sql.VarChar, accionManual)
          .input('desc', sql.NVarChar, `${accionManual === 'eliminar' ? 'Eliminar' : accionManual === 'reparar' ? 'Reparar' : 'Red Tag'}: ${nombre}`);
        if (accionManual === 'red_tag' && fechaCompromiso) {
          insReq.input('fecha', sql.Date, fechaCompromiso);
          await insReq.query(`INSERT INTO CincoS_Acciones (ElementoId, Tipo, Descripcion, FechaCompromiso) VALUES (@eid, @tipo, @desc, @fecha)`);
        } else {
          await insReq.query(`INSERT INTO CincoS_Acciones (ElementoId, Tipo, Descripcion) VALUES (@eid, @tipo, @desc)`);
        }
      }
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/cincos/elementos/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const id = parseInt(req.params.id);
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM CincoS_Acciones WHERE ElementoId=@id`);
    await pool.request().input('id', sql.Int, id).query(`DELETE FROM CincoS_Elementos WHERE ElementoId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Acciones ──
app.get('/api/cincos/acciones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { proyectoId, tipo, estatus } = req.query;
    const userId = req.usuario.id;
    const rol = (req.usuario.rol || '').toLowerCase();
    const esAdmin = ['admin', 'administrador', 'lean'].includes(rol);
    let q = `SELECT ac.*, e.Nombre AS Elemento, e.Foto, e.Cantidad, e.Clasificacion, e.FrecuenciaUso, e.Estado AS EstadoElemento,
                    a.Nombre AS Area, a.AreaId, a.Champion, t.Nombre AS Terminal
             FROM CincoS_Acciones ac
             JOIN CincoS_Elementos e ON ac.ElementoId = e.ElementoId
             JOIN CincoS_Areas a ON e.AreaId = a.AreaId
             JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
             WHERE t.ProyectoId = @pid`;
    const request = pool.request().input('pid', sql.Int, parseInt(proyectoId));
    if (!esAdmin) { q += ` AND a.ChampionId = @uid`; request.input('uid', sql.Int, userId); }
    if (tipo) { q += ` AND ac.Tipo = @tipo`; request.input('tipo', sql.VarChar, tipo); }
    if (estatus) { q += ` AND ac.Estatus = @estatus`; request.input('estatus', sql.VarChar, estatus); }
    q += ` ORDER BY CASE ac.Estatus WHEN 'pendiente' THEN 0 WHEN 'en_proceso' THEN 1 ELSE 2 END, ac.AccionId DESC`;
    const r = await request.query(q);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/cincos/acciones/:id', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const { estatus, notas, responsable, fechaCompromiso, accionRealizada } = req.body;
    // Red Tags require accionRealizada to be completed
    if (estatus === 'completado') {
      const check = await pool.request().input('id', sql.Int, parseInt(req.params.id))
        .query(`SELECT Tipo, AccionRealizada FROM CincoS_Acciones WHERE AccionId=@id`);
      const accion = check.recordset[0];
      if (accion && accion.Tipo === 'red_tag') {
        const textoAccion = accionRealizada || accion.AccionRealizada;
        if (!textoAccion || !textoAccion.trim()) {
          return res.status(400).json({ error: 'Debe indicar la acción realizada antes de completar un Red Tag' });
        }
      }
    }
    const sets = ['Estatus=@estatus'];
    const request = pool.request()
      .input('id', sql.Int, parseInt(req.params.id))
      .input('estatus', sql.VarChar, estatus);
    if (notas !== undefined) { sets.push('Notas=@notas'); request.input('notas', sql.NVarChar, notas); }
    if (responsable !== undefined) { sets.push('Responsable=@resp'); request.input('resp', sql.NVarChar, responsable); }
    if (fechaCompromiso !== undefined) { sets.push('FechaCompromiso=@fecha'); request.input('fecha', sql.Date, fechaCompromiso); }
    if (accionRealizada !== undefined) { sets.push('AccionRealizada=@accionRealizada'); request.input('accionRealizada', sql.NVarChar, accionRealizada); }
    if (estatus === 'completado') sets.push('FechaCompletado=SYSUTCDATETIME()');
    await request.query(`UPDATE CincoS_Acciones SET ${sets.join(', ')} WHERE AccionId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Dashboard / KPIs ──
app.get('/api/cincos/dashboard/:proyectoId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const pid = parseInt(req.params.proyectoId);
    const userId = req.usuario.id;
    const rol = (req.usuario.rol || '').toLowerCase();
    const esAdmin = ['admin', 'administrador', 'lean'].includes(rol);
    const cf = esAdmin ? '' : ' AND a.ChampionId=@uid';
    const request = pool.request().input('pid', sql.Int, pid);
    if (!esAdmin) request.input('uid', sql.Int, userId);
    const r = await request.query(`
      SELECT
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='eliminar') AS totalEliminar,
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='eliminar' AND ac.Estatus='completado') AS completadosEliminar,
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='reparar') AS totalReparar,
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='reparar' AND ac.Estatus='completado') AS completadosReparar,
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='red_tag') AS totalRedTag,
        (SELECT COUNT(*) FROM CincoS_Acciones ac JOIN CincoS_Elementos e ON ac.ElementoId=e.ElementoId JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf} AND ac.Tipo='red_tag' AND ac.Estatus='completado') AS completadosRedTag,
        (SELECT COUNT(*) FROM CincoS_Elementos e JOIN CincoS_Areas a ON e.AreaId=a.AreaId JOIN CincoS_Terminales t ON a.TerminalId=t.TerminalId WHERE t.ProyectoId=@pid${cf}) AS totalElementos
    `);
    const r2req = pool.request().input('pid', sql.Int, pid);
    if (!esAdmin) r2req.input('uid', sql.Int, userId);
    const r2 = await r2req.query(`
      SELECT a.AreaId, a.Nombre AS Area, t.Nombre AS Terminal, t.TerminalId, a.Champion, a.ChampionId,
        COUNT(DISTINCT e.ElementoId) AS elementos,
        SUM(CASE WHEN ac.Tipo='eliminar' THEN 1 ELSE 0 END) AS eliminar,
        SUM(CASE WHEN ac.Tipo='eliminar' AND ac.Estatus='completado' THEN 1 ELSE 0 END) AS eliminarOk,
        SUM(CASE WHEN ac.Tipo='reparar' THEN 1 ELSE 0 END) AS reparar,
        SUM(CASE WHEN ac.Tipo='reparar' AND ac.Estatus='completado' THEN 1 ELSE 0 END) AS repararOk,
        SUM(CASE WHEN ac.Tipo='red_tag' THEN 1 ELSE 0 END) AS redTag,
        SUM(CASE WHEN ac.Tipo='red_tag' AND ac.Estatus='completado' THEN 1 ELSE 0 END) AS redTagOk
      FROM CincoS_Areas a
      JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
      LEFT JOIN CincoS_Elementos e ON e.AreaId = a.AreaId
      LEFT JOIN CincoS_Acciones ac ON ac.ElementoId = e.ElementoId
      WHERE t.ProyectoId = @pid AND a.Activo=1${cf}
      GROUP BY a.AreaId, a.Nombre, t.Nombre, t.TerminalId, a.Champion, a.ChampionId
      ORDER BY t.Nombre, a.Nombre
    `);
    const r3 = await pool.request().input('pid', sql.Int, pid).query(`
      SELECT a.Champion, a.ChampionId,
        SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) AS total,
        SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) AS done
      FROM CincoS_Areas a
      JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
      LEFT JOIN CincoS_Elementos e ON e.AreaId = a.AreaId
      LEFT JOIN CincoS_Acciones ac ON ac.ElementoId = e.ElementoId
      WHERE t.ProyectoId = @pid AND a.Activo=1 AND ISNULL(a.Champion, '') != ''
      GROUP BY a.Champion, a.ChampionId
      ORDER BY CASE WHEN SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) = 0 THEN 0
        ELSE SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) * 100 / SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) END DESC,
        SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) DESC
    `);
    res.json({ resumen: r.recordset[0], porArea: r2.recordset, ranking: r3.recordset });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Ranking 5S (global, sin filtro de champion) ──
app.get('/api/cincos/ranking/:proyectoId', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const pid = parseInt(req.params.proyectoId);
    const r = await pool.request().input('pid', sql.Int, pid).query(`
      SELECT a.Champion, a.ChampionId,
        COUNT(DISTINCT e.ElementoId) AS elementos,
        SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) AS total,
        SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) AS done
      FROM CincoS_Areas a
      JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
      LEFT JOIN CincoS_Elementos e ON e.AreaId = a.AreaId
      LEFT JOIN CincoS_Acciones ac ON ac.ElementoId = e.ElementoId
      WHERE t.ProyectoId = @pid AND a.Activo=1 AND ISNULL(a.Champion, '') != ''
      GROUP BY a.Champion, a.ChampionId
      ORDER BY CASE WHEN SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) = 0 THEN 0
        ELSE SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) * 100 / SUM(CASE WHEN ac.AccionId IS NOT NULL THEN 1 ELSE 0 END) END DESC,
        SUM(CASE WHEN ac.Estatus='completado' THEN 1 ELSE 0 END) DESC
    `);
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Upload foto 5S ──
app.post('/api/upload/foto-5s', autenticar, async (req, res) => {
  try {
    const { base64 } = req.body;
    if (!base64) return res.status(400).json({ error: 'No se recibió imagen' });
    const result = await cloudinary.uploader.upload(base64, {
      folder: '5s',
      resource_type: 'image',
    });
    console.log(`✅ Foto 5S subida a Cloudinary: ${result.secure_url}`);
    res.json({ url: result.secure_url });
  } catch (err) {
    console.log('❌ Error Cloudinary 5S:', err.message);
    res.status(500).json({ error: err.message || 'No se pudo subir la imagen' });
  }
});

// ── Notificaciones 5S ──
app.get('/api/cincos/notificaciones', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const uid = req.usuario.id || req.usuario.UsuarioId;
    if (!uid) return res.json([]);
    const rol = req.usuario.rol || '';
    // Admin or roles with 'cincos' permission see all notifications
    let verTodas = rol === 'admin';
    if (!verTodas) {
      const perm = await pool.request().input('rol', sql.VarChar, rol).input('vista', sql.VarChar, 'cincos')
        .query(`SELECT 1 AS tiene FROM PermisosRol WHERE Rol=@rol AND Vista=@vista`);
      verTodas = perm.recordset.length > 0;
    }
    let r;
    if (verTodas) {
      r = await pool.request()
        .query(`SELECT TOP 100 n.*, u.Nombre AS UsuarioNombre
                FROM CincoS_Notificaciones n
                LEFT JOIN Usuarios u ON n.UsuarioId = u.UsuarioId
                ORDER BY n.FechaCreacion DESC`);
    } else {
      r = await pool.request().input('uid', sql.Int, uid)
        .query(`SELECT TOP 50 * FROM CincoS_Notificaciones WHERE UsuarioId=@uid ORDER BY FechaCreacion DESC`);
    }
    res.json(r.recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/cincos/notificaciones/:id/leer', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    await pool.request().input('id', sql.Int, parseInt(req.params.id))
      .query(`UPDATE CincoS_Notificaciones SET Leida=1 WHERE NotificacionId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/cincos/notificaciones/leer-todas', autenticar, async (req, res) => {
  try {
    if (!ensurePool(res)) return;
    const uid = req.usuario.id || req.usuario.UsuarioId;
    const rol = req.usuario.rol || '';
    let verTodas = rol === 'admin';
    if (!verTodas) {
      const perm = await pool.request().input('rol', sql.VarChar, rol).input('vista', sql.VarChar, 'cincos')
        .query(`SELECT 1 AS tiene FROM PermisosRol WHERE Rol=@rol AND Vista=@vista`);
      verTodas = perm.recordset.length > 0;
    }
    if (verTodas) {
      await pool.request().query(`UPDATE CincoS_Notificaciones SET Leida=1 WHERE Leida=0`);
    } else {
      await pool.request().input('uid', sql.Int, uid)
        .query(`UPDATE CincoS_Notificaciones SET Leida=1 WHERE UsuarioId=@uid AND Leida=0`);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Cron: generar recordatorios para Red Tags con fecha compromiso próxima
async function generarRecordatoriosRedTag() {
  try {
    if (!pool) return;
    // Red tags pendientes con fecha compromiso en los próximos 3 días o vencidos
    const r = await pool.request().query(`
      SELECT ac.AccionId, ac.FechaCompromiso, ac.Descripcion, e.Nombre AS Elemento,
             a.ChampionId, a.Nombre AS Area, t.Nombre AS Terminal
      FROM CincoS_Acciones ac
      JOIN CincoS_Elementos e ON ac.ElementoId = e.ElementoId
      JOIN CincoS_Areas a ON e.AreaId = a.AreaId
      JOIN CincoS_Terminales t ON a.TerminalId = t.TerminalId
      WHERE ac.Tipo = 'red_tag'
        AND ac.Estatus != 'completado'
        AND ac.FechaCompromiso IS NOT NULL
        AND a.ChampionId IS NOT NULL
        AND DATEDIFF(day, GETDATE(), ac.FechaCompromiso) <= 3
    `);
    for (const row of r.recordset) {
      const diffDays = Math.round((new Date(row.FechaCompromiso) - new Date()) / (1000 * 60 * 60 * 24));
      // Evitar duplicados: no crear si ya existe una notificación hoy para esta acción
      const exists = await pool.request()
        .input('uid', sql.Int, row.ChampionId)
        .input('aid', sql.Int, row.AccionId)
        .query(`SELECT 1 FROM CincoS_Notificaciones
                WHERE UsuarioId=@uid AND AccionId=@aid AND CAST(FechaCreacion AS DATE)=CAST(GETDATE() AS DATE)`);
      if (exists.recordset.length) continue;

      let titulo, mensaje;
      if (diffDays < 0) {
        titulo = `⚠ Red Tag vencido: ${row.Elemento}`;
        mensaje = `La fecha compromiso para "${row.Elemento}" (${row.Area} — ${row.Terminal}) venció hace ${Math.abs(diffDays)} día(s). Requiere atención inmediata.`;
      } else if (diffDays === 0) {
        titulo = `Red Tag vence hoy: ${row.Elemento}`;
        mensaje = `Hoy vence la fecha compromiso para "${row.Elemento}" (${row.Area} — ${row.Terminal}).`;
      } else {
        titulo = `Red Tag próximo a vencer: ${row.Elemento}`;
        mensaje = `Faltan ${diffDays} día(s) para la fecha compromiso de "${row.Elemento}" (${row.Area} — ${row.Terminal}).`;
      }
      await pool.request()
        .input('uid', sql.Int, row.ChampionId)
        .input('aid', sql.Int, row.AccionId)
        .input('titulo', sql.NVarChar, titulo)
        .input('msg', sql.NVarChar, mensaje)
        .query(`INSERT INTO CincoS_Notificaciones (UsuarioId, AccionId, Titulo, Mensaje) VALUES (@uid, @aid, @titulo, @msg)`);
    }
  } catch (e) {
    console.log('⚠️ Error generando recordatorios Red Tag:', e.message);
  }
}

// Ejecutar cron cada 6 horas
setInterval(generarRecordatoriosRedTag, 6 * 60 * 60 * 1000);
// Primera ejecución a los 30 segundos de iniciar
setTimeout(generarRecordatoriosRedTag, 30000);

// ─── DORMITORIOS ─────────────────────────────────────────────────────────────

// Listar todos los dormitorios con ocupantes activos
app.get('/api/dormitorios', autenticar, async (req, res) => {
  try {
    const { recordset: dormitorios } = await pool.request().query(`
      SELECT d.*,
        (SELECT COUNT(*) FROM DormitorioOcupantes o WHERE o.DormitorioId=d.DormitorioId AND o.Activo=1) AS OcupantesActuales
      FROM Dormitorios d ORDER BY d.Planta, d.Codigo`);
    const { recordset: ocupantes } = await pool.request().query(`
      SELECT * FROM DormitorioOcupantes WHERE Activo=1 ORDER BY FechaCheckIn`);
    res.json({ dormitorios, ocupantes });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/dormitorios/generaciones', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const { recordset } = await poolUDAT.request().query(`
      SELECT GeneracionId, Nombre FROM dbo.Generacion
      WHERE Nombre LIKE 'Generacion %'
      ORDER BY GeneracionId DESC`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/dormitorios/buscar-alumnos', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const genNum = req.query.generacion || '';
    if (!genNum) return res.json([]);
    const { recordset: asignados } = await pool.request().query(`SELECT Matricula FROM DormitorioOcupantes WHERE Activo=1`);
    const asignadosSet = new Set(asignados.map(a => a.Matricula));
    const rq = poolUDAT.request().input('mat', sql.NVarChar, `%G${genNum}%`);
    let filtroExtra = '';
    if (req.query.q) { rq.input('q', sql.NVarChar, `%${req.query.q}%`); filtroExtra = ` AND (o.Nombre + ' ' + ISNULL(o.ApellidoPaterno,'') LIKE @q OR o.Matricula LIKE @q)`; }
    const { recordset } = await rq.query(`
      SELECT o.OperadorId AS Id, o.Matricula,
        LTRIM(RTRIM(ISNULL(o.Nombre,'') + ' ' + ISNULL(o.ApellidoPaterno,'') + ' ' + ISNULL(o.ApellidoMaterno,''))) AS NombreCompleto,
        ISNULL(emp.Nombre,'') AS Empresa
      FROM dbo.Operador o
      LEFT JOIN dbo.Empresa emp ON emp.EmpresaId = o.EmpresaId
      WHERE (o.Eliminado = 0 OR o.Eliminado IS NULL)
        AND o.Matricula LIKE @mat
        ${filtroExtra}
      ORDER BY o.ApellidoPaterno, o.ApellidoMaterno, o.Nombre`);
    const filtered = recordset.filter(r => !asignadosSet.has(r.Matricula));
    res.json(filtered);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Buscar operadores del grupo (STG.OperadoresHomologados en biUDAT)
app.get('/api/dormitorios/buscar-operadores', autenticar, async (req, res) => {
  try {
    const { recordset: asignados } = await pool.request().query(`SELECT Matricula FROM DormitorioOcupantes WHERE Activo=1`);
    const asignadosSet = new Set(asignados.map(a => a.Matricula));
    let filtroExtra = '';
    const rq = pool.request();
    if (req.query.q) {
      rq.input('q', sql.NVarChar, `%${req.query.q}%`);
      filtroExtra = ` AND (o.OperadorNombre LIKE @q OR CAST(o.OperadorHomologadoId AS NVARCHAR) LIKE @q)`;
    }
    if (req.query.empresa) {
      rq.input('emp', sql.Int, parseInt(req.query.empresa));
      filtroExtra += ` AND o.EmpresaId = @emp`;
    }
    const { recordset } = await rq.query(`
      SELECT o.OperadorHomologadoId AS Id,
        ISNULL(o.NumeroEmpleadoCompuesto, CAST(o.OperadorHomologadoId AS NVARCHAR)) AS Matricula,
        o.OperadorNombre AS NombreCompleto,
        CASE o.EmpresaId
          WHEN 1 THEN 'ALA' WHEN 2 THEN 'TM' WHEN 3 THEN 'TLH'
          WHEN 5 THEN 'TJA' WHEN 6 THEN 'TMI' WHEN 7 THEN 'AT'
          WHEN 8 THEN 'AUTOS' WHEN 9 THEN 'FEM' WHEN 10 THEN 'TLM'
          ELSE 'Otra'
        END AS Empresa,
        o.EmpresaId
      FROM STG.OperadoresHomologados o
      WHERE o.BActivo = 1 ${filtroExtra}
      ORDER BY o.OperadorNombre`);
    const filtered = recordset.filter(r => !asignadosSet.has(r.Matricula));
    res.json(filtered);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Historial global de dormitorios (con filtros de fecha, búsqueda, habitación)
app.get('/api/dormitorios/historial-global', autenticar, async (req, res) => {
  try {
    const rq = pool.request();
    let where = '1=1';
    if (req.query.fechaDesde) { rq.input('desde', sql.Date, req.query.fechaDesde); where += ` AND o.FechaCheckIn >= @desde`; }
    if (req.query.fechaHasta) { rq.input('hasta', sql.Date, req.query.fechaHasta); where += ` AND o.FechaCheckIn <= DATEADD(day,1,@hasta)`; }
    if (req.query.q) { rq.input('q', sql.NVarChar, `%${req.query.q}%`); where += ` AND (o.NombreCompleto LIKE @q OR o.Matricula LIKE @q)`; }
    if (req.query.habitacion) { rq.input('hab', sql.NVarChar, `%${req.query.habitacion}%`); where += ` AND d.Codigo LIKE @hab`; }
    if (req.query.activo === '1') where += ` AND o.Activo = 1`;
    if (req.query.activo === '0') where += ` AND o.Activo = 0`;
    if (req.query.tipo) { rq.input('tipo', sql.NVarChar, req.query.tipo); where += ` AND ISNULL(o.TipoOcupante,'Alumno') = @tipo`; }
    const { recordset } = await rq.query(`
      SELECT o.*, d.Codigo, d.Planta, d.Tipo
      FROM DormitorioOcupantes o
      INNER JOIN Dormitorios d ON d.DormitorioId = o.DormitorioId
      WHERE ${where}
      ORDER BY o.FechaCheckIn DESC`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Detalle completo de un ocupante (con kit y plan)
app.get('/api/dormitorios/ocupante/:id/detalle', autenticar, async (req, res) => {
  try {
    const { recordset: ocu } = await pool.request().input('id', sql.Int, req.params.id).query(`
      SELECT o.*, d.Codigo, d.Planta, d.Tipo AS TipoHab, p.Nombre AS PlanNombre, p.DuracionDias AS PlanDias, p.DuracionSemanas AS PlanSemanas
      FROM DormitorioOcupantes o
      INNER JOIN Dormitorios d ON d.DormitorioId = o.DormitorioId
      LEFT JOIN PlanesEstancia p ON p.PlanEstanciaId = o.PlanEstanciaId
      WHERE o.OcupanteId = @id`);
    if (!ocu.length) return res.status(404).json({ error: 'No encontrado' });
    const { recordset: kit } = await pool.request().input('id', sql.Int, req.params.id)
      .query(`SELECT * FROM RopaCamaKit WHERE OcupanteId=@id`);
    res.json({ ...ocu[0], kit });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Detalle de alumno por matrícula (UDAT.dbo.Operador)
app.get('/api/dormitorios/detalle-alumno', autenticar, async (req, res) => {
  try {
    if (!poolUDAT) return res.status(500).json({ error: 'Sin conexión a UDAT' });
    const mat = req.query.matricula;
    if (!mat) return res.status(400).json({ error: 'Matrícula requerida' });
    const { recordset } = await poolUDAT.request().input('mat', sql.NVarChar, mat).query(`
      SELECT o.OperadorId, o.Matricula,
        LTRIM(RTRIM(ISNULL(o.Nombre,'') + ' ' + ISNULL(o.ApellidoPaterno,'') + ' ' + ISNULL(o.ApellidoMaterno,''))) AS NombreCompleto,
        o.Nombre, o.ApellidoPaterno, o.ApellidoMaterno,
        ISNULL(emp.Nombre,'') AS Empresa,
        o.FechaNacimiento, o.Sexo, o.CURP, o.Telefono, o.Correo,
        o.FechaIngreso, o.FechaEgreso
      FROM dbo.Operador o
      LEFT JOIN dbo.Empresa emp ON emp.EmpresaId = o.EmpresaId
      WHERE o.Matricula = @mat`);
    if (!recordset.length) return res.status(404).json({ error: 'Alumno no encontrado' });
    res.json(recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Detalle de operador homologado por Matricula (NumeroEmpleadoCompuesto)
app.get('/api/dormitorios/detalle-operador', autenticar, async (req, res) => {
  try {
    const mat = req.query.matricula;
    if (!mat) return res.status(400).json({ error: 'Matrícula requerida' });
    const { recordset } = await pool.request().input('mat', sql.NVarChar, mat).query(`
      SELECT o.OperadorHomologadoId, o.OperadorNombre AS NombreCompleto,
        o.NumeroEmpleadoCompuesto, o.NumeroEmpleado, o.CURP,
        o.FechaNacimiento, o.EdadYears AS Edad,
        o.FechaIngreso, o.AntiguedadYears, o.AntiguedadMonths,
        o.TelefonoCasa, o.TelefonoMovil, o.TelefonoContactoEmergencia,
        o.LicenciaNumero, o.LicenciaTipoNombre, o.LicenciaVencimientoFecha,
        o.AreaNombre, o.DivisionNombre, o.UnidadNegocioNombre,
        o.UnidadOperativaNombre, o.TerminalNombre, o.PlazaNombre,
        o.FotoUrl,
        CASE o.EmpresaId
          WHEN 1 THEN 'ALA' WHEN 2 THEN 'TM' WHEN 3 THEN 'TLH'
          WHEN 5 THEN 'TJA' WHEN 6 THEN 'TMI' WHEN 7 THEN 'AT'
          WHEN 8 THEN 'AUTOS' WHEN 9 THEN 'FEM' WHEN 10 THEN 'TLM'
          ELSE 'Otra'
        END AS Empresa
      FROM STG.OperadoresHomologados o
      WHERE o.NumeroEmpleadoCompuesto = @mat OR CAST(o.OperadorHomologadoId AS NVARCHAR) = @mat`);
    if (!recordset.length) return res.status(404).json({ error: 'Operador no encontrado' });
    res.json(recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Estadísticas de dormitorios para dashboard
app.get('/api/dormitorios/estadisticas', autenticar, async (req, res) => {
  try {
    const rq = pool.request();
    // Ocupación por día (últimos 30 días por defecto)
    const dias = parseInt(req.query.dias) || 30;
    rq.input('dias', sql.Int, dias);

    // 1. Check-ins por día
    const checkins = await rq.query(`
      SELECT CONVERT(VARCHAR(10), FechaCheckIn, 120) AS Fecha,
        COUNT(*) AS Total,
        SUM(CASE WHEN ISNULL(TipoOcupante,'Alumno')='Alumno' THEN 1 ELSE 0 END) AS Alumnos,
        SUM(CASE WHEN ISNULL(TipoOcupante,'Alumno')='Operador' THEN 1 ELSE 0 END) AS Operadores
      FROM DormitorioOcupantes
      WHERE FechaCheckIn >= DATEADD(day, -@dias, GETDATE())
      GROUP BY CONVERT(VARCHAR(10), FechaCheckIn, 120)
      ORDER BY Fecha`);

    // 2. Resumen general
    const rq2 = pool.request();
    const resumen = await rq2.query(`
      SELECT
        (SELECT COUNT(*) FROM DormitorioOcupantes WHERE Activo=1) AS HospedadosActuales,
        (SELECT COUNT(*) FROM DormitorioOcupantes) AS TotalHistorico,
        (SELECT COUNT(*) FROM DormitorioOcupantes WHERE Activo=1 AND ISNULL(TipoOcupante,'Alumno')='Alumno') AS AlumnosActivos,
        (SELECT COUNT(*) FROM DormitorioOcupantes WHERE Activo=1 AND ISNULL(TipoOcupante,'Alumno')='Operador') AS OperadoresActivos,
        (SELECT COUNT(*) FROM Dormitorios d WHERE d.Estado<>'Mantenimiento' AND (SELECT COUNT(*) FROM DormitorioOcupantes WHERE DormitorioId=d.DormitorioId AND Activo=1) < d.Capacidad) AS HabitacionesDisponibles,
        (SELECT COUNT(*) FROM Dormitorios WHERE Estado='Mantenimiento') AS HabitacionesMantenimiento,
        (SELECT COUNT(*) FROM Dormitorios) AS TotalHabitaciones,
        (SELECT SUM(Capacidad) FROM Dormitorios WHERE Estado<>'Mantenimiento') AS CapacidadTotal,
        (SELECT COUNT(*) FROM DormitorioOcupantes WHERE Activo=1) AS OcupacionActual`);

    // 3. Top habitaciones más usadas
    const rq3 = pool.request();
    const topHabitaciones = await rq3.query(`
      SELECT TOP 10 d.Codigo, d.Planta, d.Tipo, COUNT(o.OcupanteId) AS TotalUsos
      FROM DormitorioOcupantes o
      INNER JOIN Dormitorios d ON d.DormitorioId = o.DormitorioId
      GROUP BY d.Codigo, d.Planta, d.Tipo
      ORDER BY TotalUsos DESC`);

    // 4. Ocupación por empresa
    const rq4 = pool.request();
    const porEmpresa = await rq4.query(`
      SELECT ISNULL(Empresa,'Sin empresa') AS Empresa, COUNT(*) AS Total,
        SUM(CASE WHEN Activo=1 THEN 1 ELSE 0 END) AS Activos
      FROM DormitorioOcupantes
      GROUP BY Empresa
      ORDER BY Total DESC`);

    // 5. Estancia promedio (en días)
    const rq5 = pool.request();
    const estancia = await rq5.query(`
      SELECT AVG(DATEDIFF(hour, FechaCheckIn, ISNULL(FechaCheckOut, GETDATE())) / 24.0) AS PromedioEstanciaDias
      FROM DormitorioOcupantes`);

    // 6. Ocupación por generación (extraída de la matrícula: "UDAT G387 001 P02" → "Generación 387")
    let porGeneracion = [];
    try {
      const alumnosOcup = await pool.request().query(`
        SELECT Matricula, Activo FROM DormitorioOcupantes WHERE ISNULL(TipoOcupante,'Alumno')='Alumno'`);
      const conteo = {};
      alumnosOcup.recordset.forEach(a => {
        const match = (a.Matricula || '').match(/G(\d+)/i);
        const gen = match ? `Generación ${match[1]}` : 'Sin generación';
        if (!conteo[gen]) conteo[gen] = { Generacion: gen, Total: 0, Activos: 0 };
        conteo[gen].Total++;
        if (a.Activo) conteo[gen].Activos++;
      });
      porGeneracion = Object.values(conteo).sort((a, b) => {
        const na = parseInt(a.Generacion.replace(/\D/g, '')) || 0;
        const nb = parseInt(b.Generacion.replace(/\D/g, '')) || 0;
        return nb - na;
      });
    } catch (e) { console.error('Error generaciones dashboard:', e); }

    res.json({
      checkinsPorDia: checkins.recordset,
      resumen: resumen.recordset[0],
      topHabitaciones: topHabitaciones.recordset,
      porEmpresa: porEmpresa.recordset,
      porGeneracion,
      promedioEstanciaDias: estancia.recordset[0]?.PromedioEstanciaDias || 0,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Planes de estancia ──
app.get('/api/dormitorios/planes-estancia', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`SELECT * FROM PlanesEstancia WHERE Activo=1 ORDER BY DuracionDias`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/dormitorios/planes-estancia', autenticar, async (req, res) => {
  try {
    const { Nombre, DuracionDias } = req.body;
    if (!Nombre || !DuracionDias) return res.status(400).json({ error: 'Nombre y DuracionDias requeridos' });
    const semanas = Math.floor(DuracionDias / 7);
    const { recordset } = await pool.request()
      .input('Nombre', sql.NVarChar, Nombre)
      .input('Dias', sql.Int, DuracionDias)
      .input('Sem', sql.Int, semanas)
      .query(`INSERT INTO PlanesEstancia (Nombre, DuracionDias, DuracionSemanas) OUTPUT INSERTED.* VALUES (@Nombre, @Dias, @Sem)`);
    res.json(recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/dormitorios/planes-estancia/:id', autenticar, async (req, res) => {
  try {
    const { Nombre, DuracionDias, Activo } = req.body;
    const rq = pool.request().input('id', sql.Int, req.params.id);
    const sets = [];
    if (Nombre !== undefined) { rq.input('Nombre', sql.NVarChar, Nombre); sets.push('Nombre=@Nombre'); }
    if (DuracionDias !== undefined) { rq.input('Dias', sql.Int, DuracionDias); sets.push('DuracionDias=@Dias'); rq.input('Sem', sql.Int, Math.floor(DuracionDias / 7)); sets.push('DuracionSemanas=@Sem'); }
    if (Activo !== undefined) { rq.input('Activo', sql.Bit, Activo); sets.push('Activo=@Activo'); }
    if (!sets.length) return res.status(400).json({ error: 'Nada que actualizar' });
    await rq.query(`UPDATE PlanesEstancia SET ${sets.join(',')} WHERE PlanEstanciaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/dormitorios/planes-estancia/:id', autenticar, async (req, res) => {
  try {
    await pool.request().input('id', sql.Int, req.params.id)
      .query(`UPDATE PlanesEstancia SET Activo=0 WHERE PlanEstanciaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Cronograma de liberación ──
app.get('/api/dormitorios/cronograma', autenticar, async (req, res) => {
  try {
    const fechaBase = req.query.fecha || new Date().toISOString().substring(0, 10);
    const rq = pool.request().input('fecha', sql.Date, fechaBase);
    const { recordset } = await rq.query(`
      SELECT d.DormitorioId, d.Codigo, d.Planta, d.Capacidad, d.Estado,
        o.OcupanteId, o.Matricula, o.NombreCompleto, o.Empresa,
        o.FechaCheckIn, o.FechaFinEstancia, o.FechaCheckOut,
        o.PlanEstanciaId, o.Activo,
        ISNULL(o.TipoOcupante,'Alumno') AS TipoOcupante,
        p.Nombre AS PlanNombre, p.DuracionSemanas
      FROM Dormitorios d
      LEFT JOIN DormitorioOcupantes o ON o.DormitorioId=d.DormitorioId AND o.Activo=1
      LEFT JOIN PlanesEstancia p ON p.PlanEstanciaId=o.PlanEstanciaId
      ORDER BY d.Planta, d.Codigo, o.FechaFinEstancia`);

    const habitaciones = {};
    recordset.forEach(r => {
      if (!habitaciones[r.DormitorioId]) {
        habitaciones[r.DormitorioId] = {
          DormitorioId: r.DormitorioId, Codigo: r.Codigo, Planta: r.Planta,
          Capacidad: r.Capacidad, Estado: r.Estado, ocupantes: []
        };
      }
      if (r.OcupanteId) {
        habitaciones[r.DormitorioId].ocupantes.push({
          OcupanteId: r.OcupanteId, Matricula: r.Matricula,
          NombreCompleto: r.NombreCompleto, Empresa: r.Empresa,
          TipoOcupante: r.TipoOcupante,
          FechaCheckIn: r.FechaCheckIn, FechaFinEstancia: r.FechaFinEstancia,
          PlanNombre: r.PlanNombre, DuracionSemanas: r.DuracionSemanas
        });
      }
    });
    res.json(Object.values(habitaciones));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Empresas de operadores homologados (para filtro)
app.get('/api/dormitorios/empresas-operadores', autenticar, async (req, res) => {
  try {
    res.json([
      { id: 1, nombre: 'ALA' }, { id: 2, nombre: 'TM' }, { id: 3, nombre: 'TLH' },
      { id: 5, nombre: 'TJA' }, { id: 6, nombre: 'TMI' }, { id: 7, nombre: 'AT' },
      { id: 8, nombre: 'AUTOS' }, { id: 9, nombre: 'FEM' }, { id: 10, nombre: 'TLM' },
    ]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Crear dormitorio
app.post('/api/dormitorios', autenticar, async (req, res) => {
  try {
    const { Codigo, Planta, Tipo, Capacidad, Notas } = req.body;
    const { recordset } = await pool.request()
      .input('Codigo', sql.NVarChar, Codigo)
      .input('Planta', sql.NVarChar, Planta)
      .input('Tipo', sql.NVarChar, Tipo)
      .input('Capacidad', sql.Int, Capacidad || 2)
      .input('Notas', sql.NVarChar, Notas || null)
      .query(`INSERT INTO Dormitorios (Codigo, Planta, Tipo, Capacidad, Notas) OUTPUT INSERTED.* VALUES (@Codigo, @Planta, @Tipo, @Capacidad, @Notas)`);
    res.json(recordset[0]);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Guardar/obtener plano de imagen por planta
app.get('/api/dormitorios/planos', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`SELECT Planta, ImagenBase64 FROM DormitorioPlanos`);
    const planos = {};
    recordset.forEach(r => { planos[r.Planta] = r.ImagenBase64; });
    res.json(planos);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/dormitorios/planos/:planta', autenticar, async (req, res) => {
  try {
    const { imagen } = req.body;
    if (!imagen) return res.status(400).json({ error: 'Falta imagen' });
    const planta = req.params.planta;
    await pool.request()
      .input('planta', sql.NVarChar, planta)
      .input('imagen', sql.NVarChar, imagen)
      .query(`
        IF EXISTS (SELECT 1 FROM DormitorioPlanos WHERE Planta=@planta)
          UPDATE DormitorioPlanos SET ImagenBase64=@imagen, FechaActualizado=GETDATE() WHERE Planta=@planta
        ELSE
          INSERT INTO DormitorioPlanos (Planta, ImagenBase64) VALUES (@planta, @imagen)
      `);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/dormitorios/planos/:planta', autenticar, async (req, res) => {
  try {
    await pool.request()
      .input('planta', sql.NVarChar, req.params.planta)
      .query(`DELETE FROM DormitorioPlanos WHERE Planta=@planta`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Guardar posiciones de habitaciones en batch
app.put('/api/dormitorios/posiciones', autenticar, async (req, res) => {
  try {
    const { posiciones } = req.body;
    if (!Array.isArray(posiciones)) return res.status(400).json({ error: 'posiciones debe ser un array' });
    for (const p of posiciones) {
      await pool.request()
        .input('id', sql.Int, p.DormitorioId)
        .input('posX', sql.Float, p.PosX)
        .input('posY', sql.Float, p.PosY)
        .input('sizeW', sql.Float, p.SizeW != null ? p.SizeW : null)
        .input('sizeH', sql.Float, p.SizeH != null ? p.SizeH : null)
        .query(`UPDATE Dormitorios SET PosX=@posX, PosY=@posY, SizeW=@sizeW, SizeH=@sizeH WHERE DormitorioId=@id`);
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Actualizar dormitorio (estado, capacidad, notas)
app.put('/api/dormitorios/:id', autenticar, async (req, res) => {
  try {
    const { Estado, Capacidad, Notas } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('Estado', sql.NVarChar, Estado)
      .input('Capacidad', sql.Int, Capacidad)
      .input('Notas', sql.NVarChar, Notas || null)
      .query(`UPDATE Dormitorios SET Estado=@Estado, Capacidad=@Capacidad, Notas=@Notas WHERE DormitorioId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar dormitorio
app.delete('/api/dormitorios/:id', autenticar, async (req, res) => {
  try {
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM DormitorioOcupantes WHERE DormitorioId=@id`);
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM Dormitorios WHERE DormitorioId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Seed: crear todas las habitaciones iniciales
app.post('/api/dormitorios/seed', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`SELECT COUNT(*) AS c FROM Dormitorios`);
    if (recordset[0].c > 0) return res.json({ msg: 'Ya existen dormitorios, seed omitido', total: recordset[0].c });
    const rooms = [];
    for (let i = 1; i <= 15; i++) rooms.push({ Codigo: `DR-M-${String(i).padStart(2,'0')}`, Planta: 'Baja', Tipo: 'Mujeres', Capacidad: 2 });
    for (let i = 1; i <= 20; i++) rooms.push({ Codigo: `DR-H-${String(i).padStart(2,'0')}`, Planta: 'Baja', Tipo: 'Hombres', Capacidad: 2 });
    for (let i = 21; i <= 46; i++) rooms.push({ Codigo: `DR-H-${String(i).padStart(2,'0')}`, Planta: 'Alta', Tipo: 'Hombres', Capacidad: 2 });
    for (const r of rooms) {
      await pool.request()
        .input('Codigo', sql.NVarChar, r.Codigo)
        .input('Planta', sql.NVarChar, r.Planta)
        .input('Tipo', sql.NVarChar, r.Tipo)
        .input('Capacidad', sql.Int, r.Capacidad)
        .query(`INSERT INTO Dormitorios (Codigo, Planta, Tipo, Capacidad) VALUES (@Codigo, @Planta, @Tipo, @Capacidad)`);
    }
    res.json({ ok: true, total: rooms.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Piezas estándar del kit de ropa de cama
const KIT_ROPA_CAMA = ['Sábana bajera', 'Sábana superior', 'Funda de almohada', 'Almohada', 'Cobertor', 'Protector de colchón'];

// Check-in: asignar ocupante a dormitorio
app.post('/api/dormitorios/:id/checkin', autenticar, async (req, res) => {
  try {
    const { Matricula, NombreCompleto, Empresa, TipoOcupante, PlanEstanciaId, Observaciones } = req.body;
    const { recordset: dorm } = await pool.request().input('id', sql.Int, req.params.id).query(`SELECT * FROM Dormitorios WHERE DormitorioId=@id`);
    if (!dorm.length) return res.status(404).json({ error: 'Dormitorio no encontrado' });
    const { recordset: ocuActivos } = await pool.request().input('id', sql.Int, req.params.id).query(`SELECT Cama FROM DormitorioOcupantes WHERE DormitorioId=@id AND Activo=1`);
    if (ocuActivos.length >= dorm[0].Capacidad) return res.status(400).json({ error: 'Dormitorio lleno' });
    // Auto-add columns if not exist
    await pool.request().query(`IF COL_LENGTH('DormitorioOcupantes','TipoOcupante') IS NULL ALTER TABLE DormitorioOcupantes ADD TipoOcupante NVARCHAR(20) DEFAULT 'Alumno'`);
    // Auto-assign bed number
    const camasOcupadas = new Set(ocuActivos.map(o => o.Cama).filter(Boolean));
    let camaAsignada = 1;
    for (let i = 1; i <= dorm[0].Capacidad; i++) {
      if (!camasOcupadas.has(i)) { camaAsignada = i; break; }
    }
    // Calculate FechaFinEstancia from plan
    let fechaFin = null;
    if (PlanEstanciaId) {
      const { recordset: plan } = await pool.request().input('pid', sql.Int, PlanEstanciaId).query(`SELECT DuracionDias, DuracionSemanas FROM PlanesEstancia WHERE PlanEstanciaId=@pid`);
      if (plan.length) {
        const dias = plan[0].DuracionDias || (plan[0].DuracionSemanas * 7);
        fechaFin = new Date();
        fechaFin.setDate(fechaFin.getDate() + dias);
      }
    }
    const { recordset: nuevo } = await pool.request()
      .input('did', sql.Int, req.params.id)
      .input('Matricula', sql.NVarChar, Matricula)
      .input('NombreCompleto', sql.NVarChar, NombreCompleto)
      .input('Empresa', sql.NVarChar, Empresa || null)
      .input('TipoOcupante', sql.NVarChar, TipoOcupante || 'Alumno')
      .input('PlanId', sql.Int, PlanEstanciaId || null)
      .input('FechaFin', sql.DateTime, fechaFin)
      .input('Cama', sql.Int, camaAsignada)
      .input('Obs', sql.NVarChar, Observaciones || null)
      .query(`INSERT INTO DormitorioOcupantes (DormitorioId, Matricula, NombreCompleto, Empresa, TipoOcupante, PlanEstanciaId, FechaFinEstancia, Cama, Observaciones)
              OUTPUT INSERTED.* VALUES (@did, @Matricula, @NombreCompleto, @Empresa, @TipoOcupante, @PlanId, @FechaFin, @Cama, @Obs)`);
    // Create bedding kit
    const ocupanteId = nuevo[0].OcupanteId;
    for (const pieza of KIT_ROPA_CAMA) {
      await pool.request()
        .input('oid', sql.Int, ocupanteId)
        .input('pieza', sql.NVarChar, pieza)
        .query(`INSERT INTO RopaCamaKit (OcupanteId, Pieza) VALUES (@oid, @pieza)`);
    }
    // Auto-update estado
    const { recordset: cnt } = await pool.request().input('id', sql.Int, req.params.id).query(`SELECT COUNT(*) AS c FROM DormitorioOcupantes WHERE DormitorioId=@id AND Activo=1`);
    if (cnt[0].c >= dorm[0].Capacidad) {
      await pool.request().input('id', sql.Int, req.params.id).query(`UPDATE Dormitorios SET Estado='Ocupada' WHERE DormitorioId=@id`);
    }
    // Return with kit
    const { recordset: kit } = await pool.request().input('oid', sql.Int, ocupanteId).query(`SELECT * FROM RopaCamaKit WHERE OcupanteId=@oid`);
    res.json({ ...nuevo[0], kit });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Get kit de ropa de cama de un ocupante
app.get('/api/dormitorios/kit/:ocupanteId', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().input('id', sql.Int, req.params.ocupanteId)
      .query(`SELECT * FROM RopaCamaKit WHERE OcupanteId=@id`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Actualizar cantidades entregadas del kit + firma check-in
app.put('/api/dormitorios/kit/:ocupanteId', autenticar, async (req, res) => {
  try {
    const { items, firmaCheckin } = req.body;
    if (!items || !Array.isArray(items)) return res.status(400).json({ error: 'items requerido' });
    for (const item of items) {
      await pool.request()
        .input('kid', sql.Int, item.KitId)
        .input('cant', sql.Int, item.CantidadEntregada)
        .query(`UPDATE RopaCamaKit SET CantidadEntregada=@cant WHERE KitId=@kid`);
    }
    if (firmaCheckin) {
      await pool.request()
        .input('id', sql.Int, req.params.ocupanteId)
        .input('firma', sql.NVarChar, firmaCheckin)
        .query(`UPDATE DormitorioOcupantes SET FirmaCheckin=@firma WHERE OcupanteId=@id`);
    }
    const { recordset } = await pool.request().input('id', sql.Int, req.params.ocupanteId)
      .query(`SELECT * FROM RopaCamaKit WHERE OcupanteId=@id`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Check-out: liberar ocupante con inspección
app.post('/api/dormitorios/checkout/:ocupanteId', autenticar, async (req, res) => {
  try {
    const { ResponsableSalida, InspeccionCama, InspeccionMuebles, InspeccionInfraestructura,
            SinPertenencias, LimpiezaFinalizada, ObservacionesSalida, kitDevuelto, firmaCheckout } = req.body || {};
    // Update kit devolución
    if (kitDevuelto && Array.isArray(kitDevuelto)) {
      for (const item of kitDevuelto) {
        await pool.request()
          .input('kid', sql.Int, item.KitId)
          .input('cant', sql.Int, item.CantidadDevuelta != null ? item.CantidadDevuelta : 1)
          .query(`UPDATE RopaCamaKit SET CantidadDevuelta=@cant WHERE KitId=@kid`);
      }
    }
    // Update ocupante with inspection data
    await pool.request()
      .input('id', sql.Int, req.params.ocupanteId)
      .input('resp', sql.NVarChar, ResponsableSalida || null)
      .input('ic', sql.NVarChar, InspeccionCama || null)
      .input('im', sql.NVarChar, InspeccionMuebles || null)
      .input('ii', sql.NVarChar, InspeccionInfraestructura || null)
      .input('sp', sql.Bit, SinPertenencias != null ? SinPertenencias : null)
      .input('lf', sql.Bit, LimpiezaFinalizada != null ? LimpiezaFinalizada : null)
      .input('obs', sql.NVarChar, ObservacionesSalida || null)
      .input('firma', sql.NVarChar, firmaCheckout || null)
      .query(`UPDATE DormitorioOcupantes SET Activo=0, FechaCheckOut=GETDATE(),
              ResponsableSalida=@resp, InspeccionCama=@ic, InspeccionMuebles=@im,
              InspeccionInfraestructura=@ii, SinPertenencias=@sp, LimpiezaFinalizada=@lf,
              ObservacionesSalida=@obs, FirmaCheckout=@firma WHERE OcupanteId=@id`);
    // Auto-update estado
    const { recordset } = await pool.request().input('id', sql.Int, req.params.ocupanteId).query(`SELECT DormitorioId FROM DormitorioOcupantes WHERE OcupanteId=@id`);
    if (recordset.length) {
      const did = recordset[0].DormitorioId;
      const { recordset: cnt } = await pool.request().input('did', sql.Int, did).query(`SELECT COUNT(*) AS c FROM DormitorioOcupantes WHERE DormitorioId=@did AND Activo=1`);
      const { recordset: dr } = await pool.request().input('did', sql.Int, did).query(`SELECT Estado FROM Dormitorios WHERE DormitorioId=@did`);
      if (cnt[0].c === 0 && dr[0].Estado !== 'Mantenimiento') {
        await pool.request().input('did', sql.Int, did).query(`UPDATE Dormitorios SET Estado='Disponible' WHERE DormitorioId=@did`);
      }
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Historial de un dormitorio
app.get('/api/dormitorios/:id/historial', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request()
      .input('id', sql.Int, req.params.id)
      .query(`SELECT * FROM DormitorioOcupantes WHERE DormitorioId=@id ORDER BY FechaCheckIn DESC`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── LIMPIEZA DORMITORIOS ─────────────────────────────────────────────────────

// Usuarios con rol servicios generales (para vincular personal de limpieza)
app.get('/api/dormitorios/limpieza/usuarios-disponibles', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`
      SELECT u.UsuarioId, u.Nombre, u.Correo
      FROM Usuarios u
      WHERE u.Activo = 1 AND u.Rol IN ('servicios_generales_dormitorios','admin')
      AND u.UsuarioId NOT IN (SELECT ISNULL(UsuarioId,0) FROM LimpiezaPersonal)
      ORDER BY u.Nombre
    `);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Personal de limpieza - CRUD
app.get('/api/dormitorios/limpieza/personal', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`SELECT * FROM LimpiezaPersonal ORDER BY Nombre`);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/dormitorios/limpieza/personal', autenticar, async (req, res) => {
  try {
    const { Nombre, Turno, UsuarioId } = req.body;
    await pool.request()
      .input('n', sql.NVarChar, Nombre).input('t', sql.NVarChar, Turno || 'Matutino')
      .input('uid', sql.Int, UsuarioId || null)
      .query(`INSERT INTO LimpiezaPersonal (Nombre, Turno, UsuarioId) VALUES (@n, @t, @uid)`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/dormitorios/limpieza/personal/:id', autenticar, async (req, res) => {
  try {
    const { Nombre, Turno, Activo } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('n', sql.NVarChar, Nombre).input('t', sql.NVarChar, Turno)
      .input('a', sql.Bit, Activo != null ? Activo : 1)
      .query(`UPDATE LimpiezaPersonal SET Nombre=@n, Turno=@t, Activo=@a WHERE PersonalId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Mis tareas (para app del staff de limpieza - busca por UsuarioId)
app.get('/api/dormitorios/limpieza/mis-tareas', autenticar, async (req, res) => {
  try {
    const userId = req.usuario.id;
    const fecha = req.query.fecha || new Date().toISOString().substring(0, 10);
    const { recordset: personal } = await pool.request()
      .input('uid', sql.Int, userId)
      .query(`SELECT PersonalId FROM LimpiezaPersonal WHERE UsuarioId = @uid`);
    if (personal.length === 0) return res.json([]);
    const personalId = personal[0].PersonalId;
    const { recordset } = await pool.request()
      .input('pid', sql.Int, personalId).input('f', sql.Date, fecha)
      .query(`
        SELECT t.*, d.Codigo, d.Planta
        FROM LimpiezaTareas t
        INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
        WHERE t.PersonalAsignadoId = @pid AND t.FechaProgramada = @f
        ORDER BY t.Prioridad DESC, d.Codigo
      `);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/dormitorios/limpieza/personal/:id', autenticar, async (req, res) => {
  try {
    await pool.request().input('id', sql.Int, req.params.id)
      .query(`DELETE FROM LimpiezaTareas WHERE PersonalAsignadoId=@id; DELETE FROM LimpiezaPersonal WHERE PersonalId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Config
app.get('/api/dormitorios/limpieza/config', autenticar, async (req, res) => {
  try {
    const { recordset } = await pool.request().query(`SELECT TOP 1 * FROM LimpiezaConfig`);
    res.json(recordset[0] || { FrecuenciaDiaria: 1, DiaProfunda: 6, AutoAsignar: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/dormitorios/limpieza/config', autenticar, async (req, res) => {
  try {
    const { FrecuenciaDiaria, DiaProfunda, AutoAsignar } = req.body;
    await pool.request()
      .input('f', sql.Int, FrecuenciaDiaria).input('d', sql.Int, DiaProfunda).input('a', sql.Bit, AutoAsignar)
      .query(`UPDATE LimpiezaConfig SET FrecuenciaDiaria=@f, DiaProfunda=@d, AutoAsignar=@a`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Tareas - listar por semana
app.get('/api/dormitorios/limpieza/tareas', autenticar, async (req, res) => {
  try {
    const fecha = req.query.fecha || new Date().toISOString().substring(0, 10);
    const { recordset } = await pool.request().input('f', sql.Date, fecha).query(`
      DECLARE @inicio DATE = DATEADD(DAY, 1-DATEPART(WEEKDAY, @f), @f)
      DECLARE @fin DATE = DATEADD(DAY, 6, @inicio)
      SELECT t.*, d.Codigo, d.Planta, p.Nombre AS PersonalNombre
      FROM LimpiezaTareas t
      INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
      LEFT JOIN LimpiezaPersonal p ON p.PersonalId = t.PersonalAsignadoId
      WHERE t.FechaProgramada BETWEEN @inicio AND @fin
      ORDER BY t.FechaProgramada, d.Codigo
    `);
    res.json(recordset);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Generar tareas automáticamente para una semana
app.post('/api/dormitorios/limpieza/generar', autenticar, async (req, res) => {
  try {
    const fecha = req.body.fecha || new Date().toISOString().substring(0, 10);
    const { recordset: config } = await pool.request().query(`SELECT TOP 1 * FROM LimpiezaConfig`);
    const cfg = config[0] || { FrecuenciaDiaria: 1, DiaProfunda: 6, AutoAsignar: true };

    // Calcular inicio de semana (lunes)
    const d = new Date(fecha);
    const dayOfWeek = d.getDay();
    const diff = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const lunes = new Date(d); lunes.setDate(d.getDate() + diff);

    // Obtener cuartos ocupados
    const { recordset: ocupados } = await pool.request().query(`
      SELECT DISTINCT DormitorioId FROM DormitorioOcupantes WHERE Activo = 1
    `);
    const dormIds = ocupados.map(o => o.DormitorioId);
    if (dormIds.length === 0) return res.json({ ok: true, generadas: 0 });

    // Obtener personal activo
    const { recordset: personal } = await pool.request().query(`SELECT * FROM LimpiezaPersonal WHERE Activo = 1 ORDER BY PersonalId`);

    // Eliminar tareas existentes de esa semana para regenerar
    const lunesStr = lunes.toISOString().substring(0, 10);
    const domingo = new Date(lunes); domingo.setDate(lunes.getDate() + 6);
    const domingoStr = domingo.toISOString().substring(0, 10);
    await pool.request()
      .input('ini', sql.Date, lunesStr).input('fin', sql.Date, domingoStr)
      .query(`DELETE FROM LimpiezaTareas WHERE FechaProgramada BETWEEN @ini AND @fin AND Estado = 'Pendiente'`);

    let generadas = 0;
    let asignIdx = 0;

    for (let dia = 0; dia < 7; dia++) {
      const fechaDia = new Date(lunes);
      fechaDia.setDate(lunes.getDate() + dia);
      const fechaStr = fechaDia.toISOString().substring(0, 10);
      const diaSemana = fechaDia.getDay();

      for (const dormId of dormIds) {
        // Diaria según frecuencia
        if (dia % cfg.FrecuenciaDiaria === 0) {
          const personalId = personal.length > 0 && cfg.AutoAsignar ? personal[asignIdx % personal.length].PersonalId : null;
          await pool.request()
            .input('did', sql.Int, dormId).input('fp', sql.Date, fechaStr)
            .input('pid', sql.Int, personalId).input('tipo', sql.NVarChar, 'Diaria')
            .input('prio', sql.NVarChar, 'Normal')
            .query(`INSERT INTO LimpiezaTareas (DormitorioId, Tipo, FechaProgramada, PersonalAsignadoId, Prioridad) VALUES (@did, @tipo, @fp, @pid, @prio)`);
          asignIdx++;
          generadas++;
        }

        // Profunda el día configurado
        if (diaSemana === cfg.DiaProfunda) {
          const personalId = personal.length > 0 && cfg.AutoAsignar ? personal[asignIdx % personal.length].PersonalId : null;
          await pool.request()
            .input('did', sql.Int, dormId).input('fp', sql.Date, fechaStr)
            .input('pid', sql.Int, personalId).input('tipo', sql.NVarChar, 'Profunda')
            .input('prio', sql.NVarChar, 'Alta')
            .query(`INSERT INTO LimpiezaTareas (DormitorioId, Tipo, FechaProgramada, PersonalAsignadoId, Prioridad) VALUES (@did, @tipo, @fp, @pid, @prio)`);
          asignIdx++;
          generadas++;
        }
      }
    }

    res.json({ ok: true, generadas });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Actualizar tarea individual (reasignar, cambiar estado, etc.)
app.put('/api/dormitorios/limpieza/tareas/:id', autenticar, async (req, res) => {
  try {
    const { PersonalAsignadoId, Estado, Prioridad, HoraInicio, HoraFin, Observaciones } = req.body;
    await pool.request()
      .input('id', sql.Int, req.params.id)
      .input('pid', sql.Int, PersonalAsignadoId || null)
      .input('e', sql.NVarChar, Estado || 'Pendiente')
      .input('p', sql.NVarChar, Prioridad || 'Normal')
      .input('hi', sql.NVarChar, HoraInicio || null)
      .input('hf', sql.NVarChar, HoraFin || null)
      .input('obs', sql.NVarChar, Observaciones || null)
      .query(`UPDATE LimpiezaTareas SET PersonalAsignadoId=@pid, Estado=@e, Prioridad=@p, HoraInicio=@hi, HoraFin=@hf, Observaciones=@obs WHERE TareaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Eliminar tarea
app.delete('/api/dormitorios/limpieza/tareas/:id', autenticar, async (req, res) => {
  try {
    await pool.request().input('id', sql.Int, req.params.id).query(`DELETE FROM LimpiezaTareas WHERE TareaId=@id`);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Resumen del día
app.get('/api/dormitorios/limpieza/resumen', autenticar, async (req, res) => {
  try {
    const fecha = req.query.fecha || new Date().toISOString().substring(0, 10);
    const { recordset } = await pool.request().input('f', sql.Date, fecha).query(`
      SELECT
        COUNT(*) AS Total,
        SUM(CASE WHEN Estado='Pendiente' THEN 1 ELSE 0 END) AS Pendientes,
        SUM(CASE WHEN Estado='En progreso' THEN 1 ELSE 0 END) AS EnProgreso,
        SUM(CASE WHEN Estado='Completada' THEN 1 ELSE 0 END) AS Completadas,
        SUM(CASE WHEN Tipo='Diaria' THEN 1 ELSE 0 END) AS Diarias,
        SUM(CASE WHEN Tipo='Profunda' THEN 1 ELSE 0 END) AS Profundas,
        SUM(CASE WHEN Tipo='Salida' THEN 1 ELSE 0 END) AS Salidas
      FROM LimpiezaTareas WHERE FechaProgramada = @f
    `);
    // Carga por persona
    const { recordset: carga } = await pool.request().input('f', sql.Date, fecha).query(`
      SELECT p.PersonalId, p.Nombre, p.Turno,
        COUNT(t.TareaId) AS TotalTareas,
        SUM(CASE WHEN t.Estado='Completada' THEN 1 ELSE 0 END) AS Completadas
      FROM LimpiezaPersonal p
      LEFT JOIN LimpiezaTareas t ON t.PersonalAsignadoId = p.PersonalId AND t.FechaProgramada = @f
      WHERE p.Activo = 1
      GROUP BY p.PersonalId, p.Nombre, p.Turno
      ORDER BY p.Nombre
    `);
    res.json({ resumen: recordset[0], cargaPersonal: carga });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Historial de limpieza con cumplimiento
app.get('/api/dormitorios/limpieza/historial', autenticar, async (req, res) => {
  try {
    const fechaDesde = req.query.fechaDesde || new Date(Date.now() - 30*86400000).toISOString().substring(0, 10);
    const fechaHasta = req.query.fechaHasta || new Date().toISOString().substring(0, 10);
    const planta = req.query.planta || '';
    const personalId = req.query.personalId || '';

    let where = 'WHERE t.FechaProgramada BETWEEN @fd AND @fh';
    if (planta) where += ' AND d.Planta = @pl';
    if (personalId) where += ' AND t.PersonalAsignadoId = @pid';

    const rq = pool.request()
      .input('fd', sql.Date, fechaDesde)
      .input('fh', sql.Date, fechaHasta);
    if (planta) rq.input('pl', sql.NVarChar, planta);
    if (personalId) rq.input('pid', sql.Int, personalId);

    const { recordset: tareas } = await rq.query(`
      SELECT t.TareaId, t.DormitorioId, t.Tipo, t.FechaProgramada, t.Estado, t.Prioridad,
        t.HoraInicio, t.HoraFin, t.Observaciones, t.PersonalAsignadoId,
        d.Codigo, d.Planta, p.Nombre AS PersonalNombre
      FROM LimpiezaTareas t
      INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
      LEFT JOIN LimpiezaPersonal p ON p.PersonalId = t.PersonalAsignadoId
      ${where}
      ORDER BY t.FechaProgramada DESC, d.Codigo
    `);

    // Resumen de cumplimiento
    const rq2 = pool.request()
      .input('fd', sql.Date, fechaDesde)
      .input('fh', sql.Date, fechaHasta);
    if (planta) rq2.input('pl', sql.NVarChar, planta);
    if (personalId) rq2.input('pid', sql.Int, personalId);

    const { recordset: resumen } = await rq2.query(`
      SELECT
        COUNT(*) AS Total,
        SUM(CASE WHEN Estado='Completada' THEN 1 ELSE 0 END) AS Completadas,
        SUM(CASE WHEN Estado='Pendiente' THEN 1 ELSE 0 END) AS Pendientes,
        SUM(CASE WHEN Estado='En progreso' THEN 1 ELSE 0 END) AS EnProgreso
      FROM LimpiezaTareas t
      INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
      ${where}
    `);

    // Cumplimiento por persona
    const rq3 = pool.request()
      .input('fd', sql.Date, fechaDesde)
      .input('fh', sql.Date, fechaHasta);
    if (planta) rq3.input('pl', sql.NVarChar, planta);
    if (personalId) rq3.input('pid', sql.Int, personalId);

    const { recordset: porPersona } = await rq3.query(`
      SELECT p.PersonalId, p.Nombre,
        COUNT(t.TareaId) AS Total,
        SUM(CASE WHEN t.Estado='Completada' THEN 1 ELSE 0 END) AS Completadas
      FROM LimpiezaPersonal p
      INNER JOIN LimpiezaTareas t ON t.PersonalAsignadoId = p.PersonalId
      INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
      ${where}
      GROUP BY p.PersonalId, p.Nombre
      ORDER BY p.Nombre
    `);

    // Cumplimiento por habitación
    const rq4 = pool.request()
      .input('fd', sql.Date, fechaDesde)
      .input('fh', sql.Date, fechaHasta);
    if (planta) rq4.input('pl', sql.NVarChar, planta);
    if (personalId) rq4.input('pid', sql.Int, personalId);

    const { recordset: porHabitacion } = await rq4.query(`
      SELECT d.Codigo, d.Planta,
        COUNT(t.TareaId) AS Total,
        SUM(CASE WHEN t.Estado='Completada' THEN 1 ELSE 0 END) AS Completadas
      FROM LimpiezaTareas t
      INNER JOIN Dormitorios d ON d.DormitorioId = t.DormitorioId
      ${where}
      GROUP BY d.Codigo, d.Planta
      ORDER BY d.Codigo
    `);

    res.json({ tareas, resumen: resumen[0], porPersona, porHabitacion });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── SERVER ───────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`🚀 Servidor corriendo en puerto ${PORT}`));
