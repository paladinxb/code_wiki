const fieldConfig = {
    1: { 
        field: 'uuid', 
        source: 't.token_id', 
        decode: v => v 
    },
    2: { 
        field: 'camera',
        source: 't.data->>\'camera\'',
        decode: async (value, client) => {
            const res = await client.query(
                `SELECT description_ru 
                 FROM directory.cameras 
                 WHERE id = $1 OR code = $1`, 
                [value]
            );
            return res.rows[0]?.description_ru || 'Неизвестная камера';
        },
        filter: async (value, client) => {
            let id = value;
            const lookupRes = await client.query(
                `SELECT id FROM directory.cameras WHERE code = $1 OR id::text = $1 LIMIT 1`,
                [value]
            );
            if (lookupRes.rows[0]) {
                id = lookupRes.rows[0].id;
            }

            return {
                condition: `t.data->>'camera' = $1`,
                params: [id]
            };
        }
    },
    3: { 
        field: 'wagon_number', 
        source: 't.data->>\'nom_vag\'', 
        decode: v => v,
        filter: (value) => ({
            condition: `t.data->>'nom_vag' = $1`,
            params: [value]
        })
    },
    4: {
        field: 'zone',
        source: 't.data->>\'id_zones\'',
        decode: async (value, client) => {
            const res = await client.query(
                `SELECT description_ru 
                 FROM directory.zones 
                 WHERE id = $1 OR code = $1`, 
                [value]
            );
            return res.rows[0]?.description_ru || 'Неизвестная зона';
        },
        filter: async (value, client) => {
            let id = value;
            const lookupRes = await client.query(
                `SELECT id FROM directory.zones WHERE code = $1 OR id::text = $1 LIMIT 1`,
                [value]
            );
            if (lookupRes.rows[0]) {
                id = lookupRes.rows[0].id;
            }

            return {
                condition: `t.data->>'id_zones' = $1`,
                params: [id]
            };
        }
    },
    5: {
        field: 'object_type',
        source: 't.data->>\'id_object\'',
        decode: async (value, client) => {
            const res = await client.query(
                `SELECT description_ru 
                 FROM directory.objects 
                 WHERE id = $1 OR code = $1`, 
                [value]
            );
            return res.rows[0]?.description_ru || 'Неизвестный объект';
        },
        filter: async (value, client) => {
            let id = value;
            const lookupRes = await client.query(
                `SELECT id FROM directory.objects WHERE code = $1 OR id::text = $1 LIMIT 1`,
                [value]
            );
            if (lookupRes.rows[0]) {
                id = lookupRes.rows[0].id;
            }

            return {
                condition: `t.data->>'id_object' = $1`,
                params: [id]
            };
        }
    },
    6: { 
        field: 'timestamp', 
        source: 't.data->>\'timestamp\'', 
        decode: v => new Date(v).toLocaleString('ru-RU')
    },
    7: {
        field: 'event',
        source: 't.data->>\'id_cha_events\'',
        decode: async (value, client) => {
            const res = await client.query(
                `SELECT description 
                 FROM reference_storage.cha_events 
                 WHERE cha = $1`, 
                [value]
            );
            return res.rows[0]?.description || 'Неизвестное событие';
        },
        filter: (value) => ({
            condition: `t.data->>'id_cha_events' = $1`,
            params: [value]
        })
    },
    8: { 
        field: 'created_at', 
        source: 't.created_at', 
        decode: v => new Date(v).toLocaleString('ru-RU') 
    }
};

module.exports = fieldConfig;