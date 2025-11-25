import sys
import json
import psycopg2
from psycopg2 import sql
from config_d import DB_CONFIG

def get_wagons_info(vag_numbers):
    results = []
    
    try:
        # Создаем соединение с базой данных
        conn = psycopg2.connect(**DB_CONFIG)
        cursor = conn.cursor()

        # Формируем UNION ALL запрос для всех 50 таблиц для каждого вагона
        for vag_number in vag_numbers:
            try:
                # Проверяем, что номер вагона — это число
                vag_number_int = int(vag_number)
            except ValueError:
                results.append({
                    "nom_vag": vag_number,
                    "status": "error",
                    "message": "Номер вагона должен быть целым числом из 8 цифр"
                })
                continue

            try:
                query_parts = []
                for i in range(1, 51):
                    table_name = f"nom_vag_{i}"
                    query_parts.append(
                        sql.SQL("SELECT nom_vag, id_vag_type FROM vector_dict.{} WHERE nom_vag = {}")
                        .format(sql.Identifier(table_name), sql.Literal(vag_number_int)))
                
                union_query = sql.SQL("\nUNION ALL\n").join(query_parts)

                full_query = sql.SQL("""
                WITH all_vagons AS (
                    {union_query}
                )
                SELECT 
                    v.nom_vag,
                    CASE 
                        WHEN vt.solid_bottom THEN 'Глуходонный'
                        ELSE 'С люками'
                    END,
                    TRUE as found
                FROM 
                    all_vagons v
                JOIN 
                    vector_dict.sp_vag_type vt ON v.id_vag_type = vt.id_vag_type;
                """).format(union_query=union_query)

                cursor.execute(full_query)
                result = cursor.fetchone()

                if result:
                    results.append({
                        "nom_vag": result[0],
                        "status": "found",
                        "type": result[1],
                        "is_solid_bottom": result[1] == "Глуходонный"
                    })
                else:
                    results.append({
                        "nom_vag": vag_number_int,
                        "status": "not_found",
                        "message": "Вагон не найден в базе данных"
                    })

            except Exception as e:
                results.append({
                    "nom_vag": vag_number_int,
                    "status": "error",
                    "message": f"Ошибка при запросе: {str(e)}"
                })

    except Exception as e:
        return {
            "status": "error",
            "message": f"Ошибка соединения с БД: {str(e)}",
            "results": []
        }
    finally:
        if 'cursor' in locals():
            cursor.close()
        if 'conn' in locals():
            conn.close()

    return {
        "status": "success",
        "results": results
    }

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({
            "status": "error",
            "message": "Не передан JSON с номерами вагонов"
        }), file=sys.stderr)
        sys.exit(1)
    
    try:
        # Получаем JSON с номерами вагонов из аргументов командной строки
        input_json = json.loads(sys.argv[1])
        
        if not isinstance(input_json, dict) or 'wagons' not in input_json:
            raise ValueError("Неверный формат JSON. Ожидается объект с ключом 'wagons'")
            
        if not isinstance(input_json['wagons'], list):
            raise ValueError("Ключ 'wagons' должен содержать массив номеров вагонов")
            
        result = get_wagons_info(input_json['wagons'])
        print(json.dumps(result, ensure_ascii=False))
        
    except json.JSONDecodeError:
        print(json.dumps({
            "status": "error",
            "message": "Неверный формат JSON"
        }), file=sys.stderr)
        sys.exit(1)
    except Exception as e:
        print(json.dumps({
            "status": "error",
            "message": str(e)
        }), file=sys.stderr)
        sys.exit(1)