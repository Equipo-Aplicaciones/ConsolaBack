// Aperturas de locales: una apertura reúne la lista de ítems que hay que cumplir para abrir un local
// (nuevo, o uno existente que se vuelve a abrir). Cada ítem tiene un check de completado, un
// responsable (usuario del sistema o persona externa identificada solo por su correo) y,
// opcionalmente, una fecha límite.

// Ítems con que arranca la lista estándar. A partir de aquí la lista vive en la tabla
// `apertura_item_plantilla` y crece al agregar ítems desde cualquier apertura.
const ITEMS_INICIALES = [
  { clave: "nombre_codigo", grupo: "Datos", titulo: "Definir nombre y código del local", descripcion: "Nombre comercial y código de local (único en la plataforma)." },
  { clave: "empresa", grupo: "Datos", titulo: "Definir la empresa", descripcion: "Tarragona o Elemental - Pollo Stop." },
  { clave: "razon_social", grupo: "Datos", titulo: "Razón social y RUT", descripcion: "Razón social y RUT con que opera el local." },
  { clave: "formato", grupo: "Datos", titulo: "Definir el formato", descripcion: "Calle, Mall, Super o Terminal." },
  { clave: "host", grupo: "Plataforma", titulo: "Servidor del local (host)", descripcion: "Dirección del servidor SQL del local; con ella se consultan las ventas, los tótems y las tareas." },
  { clave: "registro_plataforma", grupo: "Plataforma", titulo: "Registrar el local en la plataforma", descripcion: "Alta del local en Administración > Locales." },
  { clave: "zonal", grupo: "Plataforma", titulo: "Asignar zonal", descripcion: "Usuario zonal responsable del local." },
  { clave: "equipamiento", grupo: "Plataforma", titulo: "Equipamiento: kiosko, KDS y llamador", descripcion: "Indicar cuáles tiene el local, con su cantidad o IP." },
  { clave: "menu", grupo: "Operación", titulo: "Menú y canales", descripcion: "Menú de origen, menú crítico y publicación en Uber, Rappi, PedidosYa y Justo." },
  { clave: "totems", grupo: "Operación", titulo: "Monitoreo de tótems", descripcion: "Incluir los tótems del local en el monitoreo." },
  { clave: "vendedores", grupo: "Operación", titulo: "Vendedores", descripcion: "Distribución de vendedores en el local." },
  { clave: "activar", grupo: "Operación", titulo: "Activar el local", descripcion: "Dejar el local activo en la plataforma cuando ya esté operativo." }
];

export async function up(knex) {
  // Lista estándar de ítems: una sola para todas las aperturas. Lo que es propio de cada apertura
  // (completado, responsable, fecha límite) se guarda en `apertura_items`.
  await knex.schema.createTable("apertura_item_plantilla", (table) => {
    table.increments("id").primary();

    // Identifica el ítem para la autodetección en locales existentes (null en los agregados a mano)
    table.string("clave", 40).unique();

    table.string("grupo", 60);
    table.string("titulo", 200).notNullable();
    table.text("descripcion");
    table.integer("orden").notNullable().defaultTo(0);

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });

  await knex("apertura_item_plantilla").insert(ITEMS_INICIALES.map((item, i) => ({ ...item, orden: i + 1 })));

  await knex.schema.createTable("aperturas", (table) => {
    table.bigIncrements("id").primary();

    // Nombre de la apertura: el del local nuevo o el del local existente
    table.string("nombre", 200).notNullable();

    // Local existente al que se vincula (null mientras el local nuevo aún no se registra)
    table.integer("connection_id")
      .references("id")
      .inTable("connections")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.integer("empresa_id")
      .references("id")
      .inTable("empresas")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.string("formato", 20);

    // null = Pendiente
    table.date("fecha_apertura");

    // EN_PREPARACION | ABIERTA | CANCELADA
    table.string("estado", 20).notNullable().defaultTo("EN_PREPARACION");

    table.text("notas");

    table.integer("creado_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index("estado");
    table.index("connection_id");
  });

  await knex.schema.createTable("apertura_items", (table) => {
    table.bigIncrements("id").primary();

    table.bigInteger("apertura_id")
      .notNullable()
      .references("id")
      .inTable("aperturas")
      .onUpdate("CASCADE")
      .onDelete("CASCADE");

    // Ítem de la lista estándar al que corresponde: título, detalle y grupo se comparten entre aperturas
    table.integer("plantilla_id")
      .references("id")
      .inTable("apertura_item_plantilla")
      .onUpdate("CASCADE")
      .onDelete("CASCADE");

    // Copia de la clave de la lista estándar (para la autodetección)
    table.string("clave", 40);

    table.string("grupo", 60);
    table.string("titulo", 200).notNullable();
    table.text("descripcion");
    table.integer("orden").notNullable().defaultTo(0);

    table.boolean("completado").notNullable().defaultTo(false);
    table.timestamp("completado_at", { useTz: true });

    table.integer("completado_por")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    // Se marcó solo porque los datos del local existente ya lo cumplían
    table.boolean("detectado").notNullable().defaultTo(false);

    // Responsable: un usuario del sistema o, si no tiene usuario, nombre y correo externos
    table.integer("asignado_a")
      .references("id")
      .inTable("users")
      .onUpdate("CASCADE")
      .onDelete("SET NULL");

    table.string("asignado_externo_nombre", 120);
    table.string("asignado_externo_email", 200);

    table.date("fecha_limite");

    // Último correo de notificación enviado al responsable
    table.timestamp("notificado_at", { useTz: true });

    table.timestamp("created_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.index("apertura_id");
    table.index("asignado_a");
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists("apertura_items");
  await knex.schema.dropTableIfExists("aperturas");
  await knex.schema.dropTableIfExists("apertura_item_plantilla");
}
