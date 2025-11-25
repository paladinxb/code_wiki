import os

# Какие расширения файлов брать
EXTENSIONS = {'.js', '.ts', '.html', '.css', '.json', '.env'}

# Какие папки и файлы ИГНОРИРОВАТЬ (Жесткий фильтр)
IGNORE_DIRS = {'node_modules', 'venv', '.git', '.idea', '.vscode', 'dist', 'build', 'coverage'}
IGNORE_FILES = {'package-lock.json', 'yarn.lock', 'project_dump.zip', 'dumper.py', '.DS_Store'}

output_file = 'full_code_context.txt'

with open(output_file, 'w', encoding='utf-8') as outfile:
    for root, dirs, files in os.walk("."):
        # Фильтрация папок на лету, чтобы не заходить внутрь node_modules
        dirs[:] = [d for d in dirs if d not in IGNORE_DIRS]
        
        for file in files:
            if file in IGNORE_FILES:
                continue
                
            _, ext = os.path.splitext(file)
            if ext in EXTENSIONS:
                file_path = os.path.join(root, file)
                
                # Записываем заголовок и содержимое
                outfile.write(f"\n{'='*50}\n")
                outfile.write(f"FILE: {file_path}\n")
                outfile.write(f"{'='*50}\n")
                
                try:
                    with open(file_path, 'r', encoding='utf-8') as infile:
                        outfile.write(infile.read())
                except Exception as e:
                    outfile.write(f"Error reading file: {e}")

print(f"Готово! Весь код собран в файл: {output_file}")